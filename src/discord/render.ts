import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageActionRowComponentBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import {
  SceneView,
  SettingsView,
  SoundscapeService,
  SoundView,
} from '../core/soundscape-service';

/** Custom-id prefix for every component this bot creates. */
export const ID = {
  toggle: 'ss:toggle',
  leave: 'ss:leave',
  volumeDown: 'ss:vol:down',
  volumeUp: 'ss:vol:up',
  board: 'ss:board',
  scene: 'ss:scene',
  pace: 'ss:pace',
  fire: 'ss:fire:',
  boardPage: 'ss:page:',
  setControl: 'ss:set:control',
  setDj: 'ss:set:dj',
  setUpload: 'ss:set:upload',
  setStay: 'ss:set:stay',
} as const;

export const COLOR = {
  live: 0xe8a33d,
  idle: 0x5b6472,
  ok: 0x4fb286,
  problem: 0xd9534f,
} as const;

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;

export interface RenderedMessage {
  embeds: EmbedBuilder[];
  components: Row[];
}

const row = (...components: MessageActionRowComponentBuilder[]): Row => {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    components,
  );
};

const volumeBar = (volume: number): string => {
  const filled = Math.round(volume * 10);
  return `${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)} ${Math.round(volume * 100)}%`;
};

const sceneLabel = (scenes: SceneView[], settings: SettingsView): string => {
  const scene = scenes.find((entry) => entry.id === settings.sceneId);
  if (scene === undefined) {
    return 'Custom mix';
  }

  return `${scene.emoji} ${scene.name}${settings.sceneDirty ? ' (edited)' : ''}`;
};

export const controlRoomUrl = (publicUrl: string, guildId: string): string => {
  return `${publicUrl}/g/${guildId}`;
};

/** The control panel: the one message people need to run a soundscape. */
export const renderPanel = (
  service: SoundscapeService,
  guildId: string,
  publicUrl: string,
): RenderedMessage => {
  const session = service.getSessionSnapshot(guildId);
  const settings = service.getSettingsView(guildId);
  const scenes = service.listSceneViews(guildId);
  const pace = service.getPaceView(guildId);

  let status: string;
  if (!session.connected) {
    status =
      session.notice ?? 'Not playing. Join a voice channel and press **Play**.';
  } else if (session.playing) {
    status = `**Playing** in <#${session.channelId}>`;
  } else {
    status = `**Paused** in <#${session.channelId}>`;
  }

  const embed = new EmbedBuilder()
    .setColor(session.playing ? COLOR.live : COLOR.idle)
    .setTitle('Soundscape')
    .setDescription(status)
    .addFields(
      { name: 'Scene', value: sceneLabel(scenes, settings), inline: true },
      { name: 'Pace', value: pace.summary, inline: true },
      { name: 'Volume', value: volumeBar(settings.volume), inline: false },
    )
    .setFooter({
      text:
        settings.controlMode === 'everyone'
          ? 'Anyone here can use these controls.'
          : 'Controls are limited to the DJ role and admins.',
    });

  const transport = row(
    new ButtonBuilder()
      .setCustomId(ID.toggle)
      .setLabel(session.playing ? 'Pause' : 'Play')
      .setEmoji(session.playing ? '⏸️' : '▶️')
      .setStyle(session.playing ? ButtonStyle.Secondary : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(ID.volumeDown)
      .setEmoji('🔉')
      .setLabel('Quieter')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(settings.volume <= 0),
    new ButtonBuilder()
      .setCustomId(ID.volumeUp)
      .setEmoji('🔊')
      .setLabel('Louder')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(settings.volume >= 1),
    new ButtonBuilder()
      .setCustomId(ID.board)
      .setEmoji('🎛️')
      .setLabel('Soundboard')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(ID.leave)
      .setLabel('Leave')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!session.connected),
  );

  const sceneSelect = new StringSelectMenuBuilder()
    .setCustomId(ID.scene)
    .setPlaceholder('Switch scene…')
    .addOptions(
      scenes.slice(0, 25).map((scene) => ({
        label: scene.name,
        value: scene.id,
        emoji: scene.emoji,
        description: scene.description.slice(0, 100),
        default: scene.id === settings.sceneId && !settings.sceneDirty,
      })),
    );

  const paceSelect = new StringSelectMenuBuilder()
    .setCustomId(ID.pace)
    .setPlaceholder('Change pace…')
    .addOptions(
      pace.presets.map((preset) => ({
        label: preset.label,
        value: preset.name,
        description: preset.description.slice(0, 100),
        default: preset.name === pace.preset,
      })),
    );

  const links = row(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('Open the control room')
      .setURL(controlRoomUrl(publicUrl, guildId)),
  );

  return {
    embeds: [embed],
    components: [transport, row(sceneSelect), row(paceSelect), links],
  };
};

const BOARD_PAGE_SIZE = 20;

/** A grid of buttons, one per one-shot sound. Uploads come first. */
export const renderSoundboard = (
  sounds: SoundView[],
  page: number,
): RenderedMessage => {
  const oneShots = sounds
    .filter((sound) => sound.kind === 'oneshot')
    .sort((left, right) => {
      if (left.builtIn !== right.builtIn) {
        return left.builtIn ? 1 : -1;
      }

      return (
        left.category.localeCompare(right.category) ||
        left.name.localeCompare(right.name)
      );
    });

  const pageCount = Math.max(1, Math.ceil(oneShots.length / BOARD_PAGE_SIZE));
  const current = Math.min(Math.max(page, 0), pageCount - 1);
  const visible = oneShots.slice(
    current * BOARD_PAGE_SIZE,
    (current + 1) * BOARD_PAGE_SIZE,
  );

  const rows: Row[] = [];
  for (let index = 0; index < visible.length; index += 5) {
    rows.push(
      row(
        ...visible.slice(index, index + 5).map((sound) => {
          return new ButtonBuilder()
            .setCustomId(`${ID.fire}${sound.key}`)
            .setLabel(sound.name.slice(0, 80))
            .setStyle(
              sound.builtIn ? ButtonStyle.Secondary : ButtonStyle.Primary,
            );
        }),
      ),
    );
  }

  if (pageCount > 1) {
    rows.push(
      row(
        new ButtonBuilder()
          .setCustomId(`${ID.boardPage}${current - 1}`)
          .setLabel('Previous')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(current === 0),
        new ButtonBuilder()
          .setCustomId(`${ID.boardPage}${current + 1}`)
          .setLabel('Next')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(current >= pageCount - 1),
      ),
    );
  }

  const embed = new EmbedBuilder()
    .setColor(COLOR.live)
    .setTitle('Soundboard')
    .setDescription(
      oneShots.length === 0
        ? 'There are no sounds to fire yet. Add some with `/sounds add`.'
        : 'Press a button to play that sound right now, over everything else.',
    );
  if (pageCount > 1) {
    embed.setFooter({ text: `Page ${current + 1} of ${pageCount}` });
  }

  return { embeds: [embed], components: rows };
};

/** The admin-only "who can do what" panel. */
export const renderAccessSettings = (
  settings: SettingsView,
  aloneTimeoutMinutes: number,
): RenderedMessage => {
  const embed = new EmbedBuilder()
    .setColor(COLOR.idle)
    .setTitle('Soundscape settings')
    .setDescription(
      [
        `**Control** ${settings.controlMode === 'everyone' ? 'Everyone can play, pause, and change the mix.' : `Only <@&${settings.djRoleId}> and admins can control the soundscape.`}`,
        `**Sounds** ${settings.uploadMode === 'admins' ? 'Only admins can add or remove sounds.' : 'Anyone who can control can add or remove sounds.'}`,
        `**Empty channels** ${settings.stayWhenEmpty ? 'I stay even when nobody is listening.' : `I leave after ${aloneTimeoutMinutes} minutes alone.`}`,
      ].join('\n'),
    );

  const control = new StringSelectMenuBuilder()
    .setCustomId(ID.setControl)
    .setPlaceholder('Who can control the soundscape?')
    .addOptions(
      {
        label: 'Everyone',
        value: 'everyone',
        description: 'Any member can play, pause and change the mix.',
        default: settings.controlMode === 'everyone',
      },
      {
        label: 'DJ role only',
        value: 'dj',
        description: 'Only the DJ role and admins. Pick the role below first.',
        default: settings.controlMode === 'dj',
      },
    );

  const djRole = new RoleSelectMenuBuilder()
    .setCustomId(ID.setDj)
    .setPlaceholder('Choose the DJ role')
    .setMinValues(0)
    .setMaxValues(1);
  if (settings.djRoleId !== null) {
    djRole.setDefaultRoles(settings.djRoleId);
  }

  const uploads = new StringSelectMenuBuilder()
    .setCustomId(ID.setUpload)
    .setPlaceholder('Who can add and remove sounds?')
    .addOptions(
      {
        label: 'Admins only',
        value: 'admins',
        description: 'Members with Manage Server.',
        default: settings.uploadMode === 'admins',
      },
      {
        label: 'Anyone who can control',
        value: 'controllers',
        description: 'Everyone allowed to run the soundscape.',
        default: settings.uploadMode === 'controllers',
      },
    );

  const stay = new ButtonBuilder()
    .setCustomId(ID.setStay)
    .setLabel(
      settings.stayWhenEmpty
        ? 'Staying in empty channels: on'
        : 'Staying in empty channels: off',
    )
    .setStyle(
      settings.stayWhenEmpty ? ButtonStyle.Success : ButtonStyle.Secondary,
    );

  return {
    embeds: [embed],
    components: [row(control), row(djRole), row(uploads), row(stay)],
  };
};

export const formatDuration = (durationMs: number): string => {
  const seconds = durationMs / 1000;
  if (seconds < 60) {
    return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  }

  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
};

export const renderSoundList = (
  sounds: SoundView[],
  category: string | null,
): EmbedBuilder => {
  const visible =
    category === null
      ? sounds
      : sounds.filter((sound) => sound.category === category);
  const groups = new Map<string, SoundView[]>();
  for (const sound of visible) {
    const group = groups.get(sound.category) ?? [];
    group.push(sound);
    groups.set(sound.category, group);
  }

  const embed = new EmbedBuilder()
    .setColor(COLOR.idle)
    .setTitle('Sound library');
  if (visible.length === 0) {
    return embed.setDescription(
      category === null
        ? 'The library is empty.'
        : `Nothing in the "${category}" category.`,
    );
  }

  const lines: string[] = [];
  for (const [name, group] of groups) {
    lines.push(`**${name}**`);
    for (const sound of group) {
      const marker = sound.mix.enabled ? '🟢' : '⚫';
      const kind = sound.kind === 'loop' ? ' · bed' : '';
      lines.push(
        `${marker} ${sound.name}${kind} · ${formatDuration(sound.durationMs)}`,
      );
    }
  }

  let description = '';
  for (const line of lines) {
    if (description.length + line.length > 3900) {
      description += '\n…and more. See the full list in the control room.';
      break;
    }
    description += `${line}\n`;
  }

  const enabled = visible.filter((sound) => sound.mix.enabled).length;
  return embed.setDescription(description).setFooter({
    text: `${enabled} of ${visible.length} switched on in the current mix`,
  });
};
