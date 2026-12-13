import {
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  Guild,
  PermissionFlagsBits,
} from 'discord.js';
import { AppConfig } from '../config';
import { SoundscapeService } from '../core/soundscape-service';
import * as logger from '../util/logger';
import { COMMANDS } from './commands';
import { BotContext } from './commands/types';
import { createInteractionHandler } from './interactions';
import { PanelManager } from './panel-manager';
import { COLOR, controlRoomUrl } from './render';

/** Permissions the invite link asks for: see channels, talk, embed, connect, speak. */
const INVITE_PERMISSIONS =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.EmbedLinks |
  PermissionFlagsBits.Connect |
  PermissionFlagsBits.Speak;

export const inviteUrl = (clientId: string, guildId?: string): string => {
  const params = new URLSearchParams({
    client_id: clientId,
    scope: 'bot applications.commands',
    permissions: INVITE_PERMISSIONS.toString(),
  });
  if (guildId !== undefined) {
    params.set('guild_id', guildId);
    params.set('disable_guild_select', 'true');
  }

  return `https://discord.com/oauth2/authorize?${params.toString()}`;
};

export const createDiscordClient = (): Client => {
  return new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });
};

const welcome = async (guild: Guild, config: AppConfig): Promise<void> => {
  const channel = guild.systemChannel;
  const me = guild.members.me;
  if (channel === null || me === null) {
    return;
  }

  const allowed = channel
    .permissionsFor(me)
    .has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ]);
  if (!allowed) {
    return;
  }

  await channel.send({
    embeds: [
      new EmbedBuilder()
        .setColor(COLOR.live)
        .setTitle(`Thanks for adding ${guild.client.user.username}`)
        .setDescription(
          [
            'This bot plays background ambience and random one-off sounds in a voice channel.',
            '',
            '**To start:** join a voice channel and use `/start`.',
            '**Controls:** `/soundscape` posts a panel with play, pause, volume and scenes.',
            `**Web mixer:** ${controlRoomUrl(config.entryUrl, guild.id)}`,
            '',
            'By default anyone can control the bot and only admins can upload sounds. Admins can change this with `/settings`.',
          ].join('\n'),
        ),
    ],
  });
};

export interface Bot {
  readonly panels: PanelManager;
  /**
   * Feed in an interaction that arrived over HTTP rather than the gateway.
   * `alreadyDeferred` means Discord has been told "working on it" already.
   */
  ingestInteraction(payload: unknown, alreadyDeferred: boolean): void;
}

/** Wire Discord events to the service. */
export const attachBot = (
  client: Client,
  service: SoundscapeService,
  config: AppConfig,
): Bot => {
  const panels = new PanelManager(client, service, config.entryUrl);
  const preDeferred = new Set<string>();
  const context: BotContext = { service, config, panels, preDeferred };
  const handleInteraction = createInteractionHandler(context);

  client.once(Events.ClientReady, (ready) => {
    logger.info(
      `Online as ${ready.user.tag} in ${ready.guilds.cache.size} server(s).`,
    );

    const payload = COMMANDS.map((command) => command.data.toJSON());
    const registration =
      config.devGuildId === null
        ? ready.application.commands.set(payload)
        : ready.application.commands.set(payload, config.devGuildId);
    registration
      .then(() => {
        logger.info(`Registered ${payload.length} slash commands.`);
      })
      .catch((error: unknown) => {
        logger.error('Could not register slash commands.', error);
      });

    void service.resumeSessions();
  });

  client.on(Events.InteractionCreate, (interaction) => {
    void handleInteraction(interaction);
  });

  client.on(Events.VoiceStateUpdate, (_previous, current) => {
    service.handleVoiceActivity(current.guild.id);
  });

  client.on(Events.GuildCreate, (guild) => {
    logger.info(`Added to server ${guild.id}.`);
    welcome(guild, config).catch((error: unknown) => {
      logger.debug(`Could not post a welcome message: ${String(error)}`);
    });
  });

  client.on(Events.GuildDelete, (guild) => {
    logger.info(`Removed from server ${guild.id}.`);
    service.forgetGuild(guild.id);
  });

  client.on(Events.Warn, (message) => {
    logger.warn(`Discord: ${message}`);
  });

  client.on(Events.Error, (error) => {
    logger.error('Discord client error.', error);
  });

  return {
    panels,
    ingestInteraction: (payload, alreadyDeferred) => {
      const id = (payload as { id?: unknown }).id;
      if (alreadyDeferred && typeof id === 'string') {
        preDeferred.add(id);
      }

      // discord.js builds the same Interaction objects from this as it does
      // from a gateway event, then emits InteractionCreate as usual.
      (
        client as unknown as {
          actions: { InteractionCreate: { handle(data: unknown): void } };
        }
      ).actions.InteractionCreate.handle(payload);
    },
  };
};
