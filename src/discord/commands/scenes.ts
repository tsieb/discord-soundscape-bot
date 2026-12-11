import {
  AutocompleteInteraction,
  EmbedBuilder,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import { ControlError } from '../../core/soundscape-service';
import { COLOR } from '../render';
import { BotContext, Command } from './types';

export const sceneAutocomplete = async (
  interaction: AutocompleteInteraction<'cached'>,
  context: BotContext,
): Promise<void> => {
  const typed = interaction.options.getFocused().toLowerCase();
  const customOnly = interaction.options.getSubcommand(false) === 'delete';
  const scenes = context.service
    .listScenes(interaction.guildId)
    .filter((scene) => !customOnly || !scene.builtIn)
    .filter((scene) => scene.name.toLowerCase().includes(typed))
    .slice(0, 25);
  await interaction.respond(
    scenes.map((scene) => ({
      name: `${scene.emoji} ${scene.name}`,
      value: scene.id,
    })),
  );
};

export const sceneCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('scene')
    .setDescription(
      'Scenes are saved mixes: which sounds are on, how loud, how often.',
    )
    .setContexts([InteractionContextType.Guild])
    .addSubcommand((subcommand) =>
      subcommand
        .setName('use')
        .setDescription('Switch to a scene.')
        .addStringOption((option) =>
          option
            .setName('scene')
            .setDescription('The scene to switch to.')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('list')
        .setDescription('Show every scene on this server.'),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('save')
        .setDescription('Save the current mix as a scene.')
        .addStringOption((option) =>
          option
            .setName('name')
            .setDescription(
              'What to call it. Reusing a name overwrites that scene.',
            )
            .setRequired(true)
            .setMaxLength(32),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('delete')
        .setDescription('Delete a saved scene.')
        .addStringOption((option) =>
          option
            .setName('scene')
            .setDescription('The scene to delete.')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    ),
  run: async ({ interaction, guildId, actor, context }) => {
    const { service } = context;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'list') {
      const settings = service.getSettingsView(guildId);
      const lines = service.listSceneViews(guildId).map((scene) => {
        const current = scene.id === settings.sceneId ? ' ◀ current' : '';
        const parts = [
          scene.beds > 0
            ? `${scene.beds} bed${scene.beds === 1 ? '' : 's'}`
            : null,
          `${scene.sounds} sound${scene.sounds === 1 ? '' : 's'}`,
        ].filter((part) => part !== null);
        return `${scene.emoji} **${scene.name}**${current}\n${scene.description} · ${parts.join(', ')}`;
      });
      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setColor(COLOR.idle)
            .setTitle('Scenes')
            .setDescription(lines.join('\n\n'))
            .setFooter({
              text: 'Switch with /scene use, or from the /soundscape panel.',
            }),
        ],
      });
      return;
    }

    if (subcommand === 'save') {
      const scene = service.saveScene(
        guildId,
        actor,
        interaction.options.getString('name', true),
      );
      await interaction.reply(`💾 Saved the current mix as **${scene.name}**.`);
      return;
    }

    const input = interaction.options.getString('scene', true);
    const scene = service
      .listScenes(guildId)
      .find(
        (entry) =>
          entry.id === input ||
          entry.name.toLowerCase() === input.trim().toLowerCase(),
      );
    if (scene === undefined) {
      throw new ControlError(
        `There is no scene called "${input}". Try /scene list.`,
      );
    }

    if (subcommand === 'delete') {
      service.deleteScene(guildId, actor, scene.id);
      await interaction.reply(`🗑️ Deleted the scene **${scene.name}**.`);
      return;
    }

    service.applyScene(guildId, actor, scene.id);
    await interaction.reply(
      `${scene.emoji} Switched to **${scene.name}**. ${scene.description}`,
    );
  },
  autocomplete: sceneAutocomplete,
};
