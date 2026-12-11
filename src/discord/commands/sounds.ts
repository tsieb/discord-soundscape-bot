import {
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { ACCEPTED_EXTENSIONS } from '../../audio/media';
import { ControlError } from '../../core/soundscape-service';
import { formatDuration, renderSoundList } from '../render';
import { Command } from './types';

const DISCORD_CDN_HOSTS = new Set([
  'cdn.discordapp.com',
  'media.discordapp.net',
]);

const soundOption =
  (description: string) =>
  (option: import('discord.js').SlashCommandStringOption) =>
    option
      .setName('sound')
      .setDescription(description)
      .setRequired(true)
      .setAutocomplete(true);

const downloadAttachment = async (
  url: string,
  maxBytes: number,
): Promise<Buffer> => {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !DISCORD_CDN_HOSTS.has(parsed.hostname)) {
    throw new ControlError('That attachment did not come from Discord.');
  }

  const response = await fetch(parsed, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new ControlError(
      'I could not download that attachment. Try uploading it again.',
    );
  }

  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > maxBytes) {
    throw new ControlError(
      `That file is too big. The limit is ${Math.round(maxBytes / 1024 / 1024)} MB.`,
    );
  }

  return data;
};

export const soundsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('sounds')
    .setDescription('Browse, fire, add and tune this server’s sounds.')
    .setContexts([InteractionContextType.Guild])
    .addSubcommand((subcommand) =>
      subcommand
        .setName('list')
        .setDescription('Show the sound library and what is switched on.')
        .addStringOption((option) =>
          option
            .setName('category')
            .setDescription('Only show this category.')
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('play')
        .setDescription('Fire one sound right now.')
        .addStringOption(soundOption('The sound to fire.')),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('add')
        .setDescription('Upload a sound to this server’s library.')
        .addAttachmentOption((option) =>
          option
            .setName('file')
            .setDescription('An audio file: MP3, WAV, OGG, FLAC, M4A or WebM.')
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName('name')
            .setDescription('What to call it. Defaults to the file name.')
            .setMaxLength(40),
        )
        .addStringOption((option) =>
          option
            .setName('category')
            .setDescription(
              'A group to file it under, like "memes" or "weather".',
            )
            .setMaxLength(24)
            .setAutocomplete(true),
        )
        .addBooleanOption((option) =>
          option
            .setName('bed')
            .setDescription(
              'Loop it continuously as a background bed instead of a one-off sound.',
            ),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('remove')
        .setDescription('Delete an uploaded sound.')
        .addStringOption(soundOption('The sound to delete.')),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('tune')
        .setDescription(
          'Switch a sound on or off, and set how loud and how often it plays.',
        )
        .addStringOption(soundOption('The sound to tune.'))
        .addBooleanOption((option) =>
          option.setName('on').setDescription('Include it in the mix?'),
        )
        .addIntegerOption((option) =>
          option
            .setName('volume')
            .setDescription('Loudness for this sound, 0 to 200 percent.')
            .setMinValue(0)
            .setMaxValue(200),
        )
        .addNumberOption((option) =>
          option
            .setName('frequency')
            .setDescription(
              'How often it is picked compared with the others. 1 is normal, 2 is twice as often.',
            )
            .setMinValue(0.1)
            .setMaxValue(10),
        ),
    ),
  run: async ({ interaction, guildId, actor, voiceChannelId, context }) => {
    const { service, config } = context;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'list') {
      await interaction.reply({
        embeds: [
          renderSoundList(
            service.listSounds(guildId),
            interaction.options.getString('category'),
          ),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (subcommand === 'add') {
      const attachment = interaction.options.getAttachment('file', true);
      const extension = attachment.name
        .slice(attachment.name.lastIndexOf('.'))
        .toLowerCase();
      if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(extension)) {
        throw new ControlError(
          'That file type is not supported. Try MP3, WAV, OGG, FLAC, M4A or WebM.',
        );
      }

      if (attachment.size > config.limits.maxUploadBytes) {
        throw new ControlError(
          `That file is too big. The limit is ${Math.round(config.limits.maxUploadBytes / 1024 / 1024)} MB.`,
        );
      }

      await interaction.deferReply();
      const data = await downloadAttachment(
        attachment.url,
        config.limits.maxUploadBytes,
      );
      const sound = await service.addSound(guildId, actor, {
        name: interaction.options.getString('name') ?? attachment.name,
        category: interaction.options.getString('category') ?? undefined,
        kind:
          interaction.options.getBoolean('bed') === true ? 'loop' : 'oneshot',
        data,
      });
      await interaction.editReply(
        sound.kind === 'loop'
          ? `➕ Added **${sound.name}** as a background bed (${formatDuration(sound.durationMs)} loop). It is switched on.`
          : `➕ Added **${sound.name}** (${formatDuration(sound.durationMs)}). It is in the mix, and on the soundboard.`,
      );
      return;
    }

    const input = interaction.options.getString('sound', true);
    const sound = service.findSound(guildId, input);
    if (sound === undefined) {
      throw new ControlError(
        `There is no sound called "${input}". Try /sounds list.`,
      );
    }

    if (subcommand === 'play') {
      await service.fire(guildId, actor, sound.key, voiceChannelId);
      await interaction.reply({
        content: `🔊 **${sound.name}**`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (subcommand === 'remove') {
      await service.removeSound(guildId, actor, sound.key);
      await interaction.reply(`🗑️ Removed **${sound.name}** from the library.`);
      return;
    }

    const on = interaction.options.getBoolean('on');
    const volume = interaction.options.getInteger('volume');
    const frequency = interaction.options.getNumber('frequency');
    if (on === null && volume === null && frequency === null) {
      throw new ControlError(
        'Choose at least one thing to change: on, volume or frequency.',
      );
    }

    const mix = service.tuneSound(guildId, actor, sound.key, {
      enabled: on ?? undefined,
      volume: volume === null ? undefined : volume / 100,
      weight: frequency ?? undefined,
    });
    const frequencyNote =
      sound.kind === 'loop' ? '' : ` · frequency ×${mix.weight}`;
    await interaction.reply(
      `🎚️ **${sound.name}** is ${mix.enabled ? 'on' : 'off'} · volume ${Math.round(mix.volume * 100)}%${frequencyNote}`,
    );
  },
  autocomplete: async (interaction, context) => {
    const focused = interaction.options.getFocused(true);
    const typed = focused.value.toLowerCase();
    const sounds = context.service.listSounds(interaction.guildId);

    if (focused.name === 'category') {
      const categories = [...new Set(sounds.map((sound) => sound.category))]
        .filter((category) => category.includes(typed))
        .slice(0, 25);
      await interaction.respond(
        categories.map((category) => ({ name: category, value: category })),
      );
      return;
    }

    const subcommand = interaction.options.getSubcommand(false);
    const matches = sounds
      .filter((sound) => {
        if (subcommand === 'play') {
          return sound.kind === 'oneshot';
        }

        return subcommand === 'remove' ? !sound.builtIn : true;
      })
      .filter(
        (sound) =>
          sound.name.toLowerCase().includes(typed) ||
          sound.category.toLowerCase().includes(typed),
      )
      .sort((left, right) => Number(left.builtIn) - Number(right.builtIn))
      .slice(0, 25);
    await interaction.respond(
      matches.map((sound) => ({
        name: `${sound.name} · ${sound.category}${sound.kind === 'loop' ? ' · bed' : ''}`,
        value: sound.key,
      })),
    );
  },
};
