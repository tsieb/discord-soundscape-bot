import {
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { PACE_PRESETS } from '../../domain/pace';
import { renderPanel, renderSoundboard } from '../render';
import { Command } from './types';
import { sceneAutocomplete } from './scenes';

const guildOnly = [InteractionContextType.Guild];

export const soundscapeCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('soundscape')
    .setDescription(
      'Open the control panel: play, pause, scenes, volume, soundboard.',
    )
    .setContexts(guildOnly),
  run: async ({ interaction, guildId, context }) => {
    const response = await interaction.reply({
      ...renderPanel(context.service, guildId, context.config.entryUrl),
      withResponse: true,
    });
    const message = response.resource?.message;
    if (message !== null && message !== undefined) {
      await context.panels.adopt(guildId, {
        channelId: message.channelId,
        messageId: message.id,
      });
    }
  },
};

export const playCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('play')
    .setDescription('Join your voice channel and start the soundscape.')
    .setContexts(guildOnly)
    .addStringOption((option) =>
      option
        .setName('scene')
        .setDescription('Switch to this scene first.')
        .setAutocomplete(true),
    ),
  run: async ({ interaction, guildId, actor, voiceChannelId, context }) => {
    const { service } = context;
    const sceneInput = interaction.options.getString('scene');
    const scene =
      sceneInput === null
        ? undefined
        : service
            .listScenes(guildId)
            .find(
              (entry) =>
                entry.id === sceneInput ||
                entry.name.toLowerCase() === sceneInput.trim().toLowerCase(),
            );
    if (sceneInput !== null && scene === undefined) {
      await interaction.reply({
        content: `There is no scene called "${sceneInput}". Try \`/scene list\`.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply();
    await service.play(guildId, actor, {
      channelId: voiceChannelId,
      sceneId: scene?.id,
    });

    const session = service.getSessionSnapshot(guildId);
    const sceneNote =
      scene === undefined ? '' : ` with **${scene.emoji} ${scene.name}**`;
    const elsewhere =
      voiceChannelId !== null && session.channelId !== voiceChannelId
        ? ' I stayed put because people are listening there.'
        : '';
    await interaction.editReply(
      `▶️ Playing in <#${session.channelId}>${sceneNote}.${elsewhere} Use \`/soundscape\` for the controls.`,
    );
  },
  autocomplete: sceneAutocomplete,
};

export const pauseCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('pause')
    .setDescription('Pause the soundscape but stay in the voice channel.')
    .setContexts(guildOnly),
  run: async ({ interaction, guildId, actor, context }) => {
    context.service.pause(guildId, actor);
    await interaction.reply('⏸️ Paused. `/play` picks it back up.');
  },
};

export const leaveCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('leave')
    .setDescription('Stop the soundscape and leave the voice channel.')
    .setContexts(guildOnly),
  run: async ({ interaction, guildId, actor, context }) => {
    context.service.leave(guildId, actor);
    await interaction.reply('👋 Left the voice channel.');
  },
};

export const volumeCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('volume')
    .setDescription('Set the master volume.')
    .setContexts(guildOnly)
    .addIntegerOption((option) =>
      option
        .setName('percent')
        .setDescription('0 to 100.')
        .setMinValue(0)
        .setMaxValue(100)
        .setRequired(true),
    ),
  run: async ({ interaction, guildId, actor, context }) => {
    const percent = interaction.options.getInteger('percent', true);
    const volume = context.service.setVolume(guildId, actor, percent / 100);
    await interaction.reply(`🔊 Volume set to ${Math.round(volume * 100)}%.`);
  },
};

export const paceCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('pace')
    .setDescription('Choose how often sounds happen.')
    .setContexts(guildOnly)
    .addStringOption((option) =>
      option
        .setName('preset')
        .setDescription('How busy the soundscape should be.')
        .setRequired(true)
        .addChoices(
          PACE_PRESETS.map((preset) => ({
            name: `${preset.label}: ${preset.description}`.slice(0, 100),
            value: preset.name,
          })),
        ),
    ),
  run: async ({ interaction, guildId, actor, context }) => {
    context.service.setPace(guildId, actor, {
      preset: interaction.options.getString('preset', true),
    });
    await interaction.reply(
      `⏱️ Pace is now **${context.service.getPaceView(guildId).summary}**.`,
    );
  },
};

export const soundboardCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('soundboard')
    .setDescription('Open a grid of buttons that fire sounds instantly.')
    .setContexts(guildOnly),
  run: async ({ interaction, guildId, context }) => {
    await interaction.reply({
      ...renderSoundboard(context.service.listSounds(guildId), 0),
      flags: MessageFlags.Ephemeral,
    });
  },
};
