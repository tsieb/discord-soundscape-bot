import {
  Collection,
  Interaction,
  MessageComponentInteraction,
  MessageFlags,
  RepliableInteraction,
} from 'discord.js';
import { isUserError } from '../core/soundscape-service';
import { requireAdmin } from '../domain/permissions';
import { Actor } from '../types';
import * as logger from '../util/logger';
import { COMMANDS } from './commands';
import { BotContext, Command } from './commands/types';
import { accessFromMember } from './directory';
import {
  ID,
  renderAccessSettings,
  renderPanel,
  renderSoundboard,
} from './render';

const VOLUME_STEP = 0.1;
const GENERIC_FAILURE =
  'Something went wrong on my side. Try again in a moment.';

const explain = (error: unknown): string => {
  return isUserError(error) ? error.message : GENERIC_FAILURE;
};

/** Tell the person what went wrong, privately, however far the reply has got. */
const reportError = async (
  interaction: RepliableInteraction,
  error: unknown,
): Promise<void> => {
  if (!isUserError(error)) {
    logger.error('Interaction failed.', error);
  }

  const content = `⚠️ ${explain(error)}`;
  try {
    if (
      interaction.deferred &&
      !interaction.replied &&
      interaction.isChatInputCommand()
    ) {
      await interaction.editReply({ content });
    } else if (interaction.deferred || interaction.replied) {
      await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    } else {
      await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    }
  } catch (replyError: unknown) {
    logger.debug(`Could not deliver an error message: ${String(replyError)}`);
  }
};

const handleComponent = async (
  interaction: MessageComponentInteraction<'cached'>,
  actor: Actor,
  context: BotContext,
): Promise<void> => {
  const { service, config, panels } = context;
  const guildId = interaction.guildId;
  const id = interaction.customId;
  const voiceChannelId = interaction.member.voice.channelId;

  // Soundboard: fire a sound, leave the board exactly as it is.
  if (id.startsWith(ID.fire)) {
    await interaction.deferUpdate();
    await service.fire(
      guildId,
      actor,
      id.slice(ID.fire.length),
      voiceChannelId,
    );
    return;
  }

  if (id.startsWith(ID.boardPage)) {
    const page = Number.parseInt(id.slice(ID.boardPage.length), 10);
    await interaction.update(
      renderSoundboard(
        service.listSounds(guildId),
        Number.isNaN(page) ? 0 : page,
      ),
    );
    return;
  }

  if (id === ID.board) {
    await interaction.reply({
      ...renderSoundboard(service.listSounds(guildId), 0),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Admin settings: apply, then redraw the settings message in place.
  if (id.startsWith('ss:set:')) {
    requireAdmin(actor);
    const current = service.getSettingsView(guildId);
    if (id === ID.setControl && interaction.isStringSelectMenu()) {
      service.updateAccess(guildId, actor, {
        controlMode: interaction.values[0] === 'dj' ? 'dj' : 'everyone',
      });
    } else if (id === ID.setDj && interaction.isRoleSelectMenu()) {
      const roleId = interaction.values[0] ?? null;
      service.updateAccess(guildId, actor, {
        djRoleId: roleId,
        // Clearing the role while control is limited to it would lock everyone out.
        controlMode: roleId === null ? 'everyone' : undefined,
      });
    } else if (id === ID.setUpload && interaction.isStringSelectMenu()) {
      service.updateAccess(guildId, actor, {
        uploadMode:
          interaction.values[0] === 'controllers' ? 'controllers' : 'admins',
      });
    } else if (id === ID.setStay) {
      service.updateAccess(guildId, actor, {
        stayWhenEmpty: !current.stayWhenEmpty,
      });
    }

    await interaction.update(
      renderAccessSettings(
        service.getSettingsView(guildId),
        config.limits.aloneTimeoutMinutes,
      ),
    );
    return;
  }

  // Everything else lives on the control panel. Acknowledge first (joining a
  // voice channel can take a few seconds), act, then redraw the panel.
  await interaction.deferUpdate();
  let failure: unknown = null;
  try {
    if (id === ID.toggle) {
      if (service.getSessionSnapshot(guildId).playing) {
        service.pause(guildId, actor);
      } else {
        await service.play(guildId, actor, { channelId: voiceChannelId });
      }
    } else if (id === ID.leave) {
      service.leave(guildId, actor);
    } else if (id === ID.volumeDown || id === ID.volumeUp) {
      const { volume } = service.getSettingsView(guildId);
      const step = id === ID.volumeUp ? VOLUME_STEP : -VOLUME_STEP;
      service.setVolume(guildId, actor, volume + step);
    } else if (id === ID.scene && interaction.isStringSelectMenu()) {
      service.applyScene(guildId, actor, interaction.values[0]);
    } else if (id === ID.pace && interaction.isStringSelectMenu()) {
      service.setPace(guildId, actor, { preset: interaction.values[0] });
    }
  } catch (error: unknown) {
    failure = error;
  }

  await interaction.editReply(renderPanel(service, guildId, config.entryUrl));
  if (service.getPanel(guildId)?.messageId === interaction.message.id) {
    panels.markFresh(guildId);
  }

  if (failure !== null) {
    throw failure;
  }
};

/**
 * The wake Lambda answers Discord with "thinking…" while the server boots, so
 * by the time such an interaction reaches us it is already deferred. Commands
 * are written against a fresh interaction; this makes the first reply or
 * update edit the deferred response instead.
 */
export const adoptDeferred = (interaction: RepliableInteraction): void => {
  const target = interaction as unknown as {
    deferred: boolean;
    reply(options: unknown): Promise<unknown>;
    deferReply(): Promise<unknown>;
    update?(options: unknown): Promise<unknown>;
    deferUpdate?(): Promise<unknown>;
    editReply(options: unknown): Promise<unknown>;
  };
  const edit = async (options: unknown): Promise<unknown> => {
    const payload: Record<string, unknown> =
      typeof options === 'string'
        ? { content: options }
        : { ...(options as Record<string, unknown>) };
    const wantsResponse = payload.withResponse === true;
    delete payload.flags;
    delete payload.withResponse;
    const message = await target.editReply(payload);
    return wantsResponse ? { resource: { message } } : message;
  };

  target.deferred = true;
  target.reply = edit;
  target.deferReply = async () => undefined;
  if (target.update !== undefined) {
    target.update = edit;
    target.deferUpdate = async () => undefined;
  }
};

export const createInteractionHandler = (
  context: BotContext,
): ((interaction: Interaction) => Promise<void>) => {
  const commands = new Collection<string, Command>(
    COMMANDS.map((command) => [command.data.name, command]),
  );
  const { service } = context;

  return async (interaction) => {
    if (interaction.isAutocomplete()) {
      const command = commands.get(interaction.commandName);
      if (command?.autocomplete === undefined || !interaction.inCachedGuild()) {
        return;
      }

      try {
        await command.autocomplete(interaction, context);
      } catch (error: unknown) {
        logger.debug(`Autocomplete failed: ${String(error)}`);
      }
      return;
    }

    if (
      !interaction.isChatInputCommand() &&
      !interaction.isMessageComponent()
    ) {
      return;
    }

    if (!interaction.inCachedGuild()) {
      await interaction.reply({
        content:
          'Soundscape works inside servers. Add me to one, then try there.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (context.preDeferred.delete(interaction.id)) {
      adoptDeferred(interaction);
    }

    try {
      const guildId = interaction.guildId;
      const actor = service.actorFor(
        guildId,
        interaction.user.id,
        accessFromMember(interaction.member),
      );

      if (interaction.isMessageComponent()) {
        if (interaction.customId.startsWith('ss:')) {
          await handleComponent(interaction, actor, context);
        }
        return;
      }

      const command = commands.get(interaction.commandName);
      if (command === undefined) {
        await interaction.reply({
          content:
            'That command has been retired. Try `/help` for the current ones.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await command.run({
        interaction,
        guildId,
        actor,
        voiceChannelId: interaction.member.voice.channelId,
        context,
      });
    } catch (error: unknown) {
      await reportError(interaction, error);
    }
  };
};
