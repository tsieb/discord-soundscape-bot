import {
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { requireAdmin } from '../../domain/permissions';
import { COLOR, controlRoomUrl, renderAccessSettings } from '../render';
import { Command } from './types';

export const settingsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('settings')
    .setDescription(
      'Admins: choose who can control the soundscape and add sounds.',
    )
    .setContexts([InteractionContextType.Guild])
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  run: async ({ interaction, guildId, actor, context }) => {
    requireAdmin(actor);
    await interaction.reply({
      ...renderAccessSettings(
        context.service.getSettingsView(guildId),
        context.config.limits.aloneTimeoutMinutes,
      ),
      flags: MessageFlags.Ephemeral,
    });
  },
};

export const helpCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('How to use Soundscape.')
    .setContexts([InteractionContextType.Guild]),
  run: async ({ interaction, guildId, context }) => {
    const embed = new EmbedBuilder()
      .setColor(COLOR.live)
      .setTitle('Soundscape')
      .setDescription(
        'Plays looping background ambience and random one-off sounds in a voice channel.',
      )
      .addFields(
        {
          name: 'Getting started',
          value:
            'Join a voice channel and use `/start`.\n`/soundscape` posts a panel with buttons for the main controls.',
        },
        {
          name: 'Adjusting it',
          value:
            '`/scene use` switches to a saved mix\n`/pace` sets how often sounds play\n`/volume` sets the overall volume\n`/sounds tune` adjusts a single sound',
        },
        {
          name: 'Your own sounds',
          value:
            '`/sounds add` uploads a sound\n`/soundboard` plays any sound on demand\n`/scene save` saves the current mix',
        },
        {
          name: 'Web mixer',
          value: `Per-sound volume, uploads and pace settings in your browser:\n${controlRoomUrl(context.config.entryUrl, guildId)}`,
        },
      )
      .setFooter({
        text: 'Admins: /settings decides who can control and upload.',
      });
    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};
