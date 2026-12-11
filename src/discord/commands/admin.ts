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
        'I sit in a voice channel and fill it with sound: background beds that loop, and one-off sounds that land at unpredictable moments.',
      )
      .addFields(
        {
          name: 'Start here',
          value:
            'Join a voice channel, then `/play`. That is it.\n`/soundscape` opens a panel with every control as a button.',
        },
        {
          name: 'Shape it',
          value:
            '`/scene use` switches the whole mood at once\n`/pace` sets how often sounds happen\n`/volume` sets how loud\n`/sounds tune` adjusts a single sound',
        },
        {
          name: 'Make it yours',
          value:
            '`/sounds add` uploads your own sounds\n`/soundboard` fires any sound on demand\n`/scene save` keeps a mix you like',
        },
        {
          name: 'The control room',
          value: `Sliders, a live view and a pace editor, in your browser:\n${controlRoomUrl(context.config.entryUrl, guildId)}`,
        },
      )
      .setFooter({
        text: 'Admins: /settings decides who can control and upload.',
      });
    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};
