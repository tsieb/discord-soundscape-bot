import {
  ChannelType,
  Client,
  Guild,
  GuildMember,
  PermissionFlagsBits,
  VoiceChannel,
} from 'discord.js';
import {
  DiscordDirectory,
  GuildInfo,
  RoleInfo,
  VoiceChannelInfo,
} from '../core/directory';
import { MemberAccess } from '../domain/permissions';

const MEMBER_CACHE_MS = 30_000;

const VOICE_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.Connect,
  PermissionFlagsBits.Speak,
];

export const accessFromMember = (member: GuildMember): MemberAccess => {
  return {
    isAdmin:
      member.guild.ownerId === member.id ||
      member.permissions.has(PermissionFlagsBits.ManageGuild),
    roleIds: [...member.roles.cache.keys()],
    voiceChannelId: member.voice.channelId,
    displayName: member.displayName,
  };
};

const describeChannel = (
  guild: Guild,
  channel: VoiceChannel,
): VoiceChannelInfo => {
  const me = guild.members.me;
  return {
    id: channel.id,
    name: channel.name,
    joinable:
      me !== null &&
      (channel.permissionsFor(me)?.has(VOICE_PERMISSIONS) ?? false),
    listeners: channel.members.filter((member) => !member.user.bot).size,
  };
};

/** Reads server facts from the discord.js gateway cache. */
export class ClientDirectory implements DiscordDirectory {
  private readonly members = new Map<
    string,
    { at: number; access: MemberAccess | null }
  >();

  constructor(private readonly client: Client) {}

  public hasGuild(guildId: string): boolean {
    return this.client.guilds.cache.has(guildId);
  }

  public getGuild(guildId: string): GuildInfo | null {
    const guild = this.client.guilds.cache.get(guildId);
    if (guild === undefined) {
      return null;
    }

    return {
      id: guild.id,
      name: guild.name,
      iconUrl: guild.iconURL({ size: 128 }),
    };
  }

  public async getMemberAccess(
    guildId: string,
    userId: string,
  ): Promise<MemberAccess | null> {
    const guild = this.client.guilds.cache.get(guildId);
    if (guild === undefined) {
      return null;
    }

    // Roles are not pushed to us (that needs a privileged intent), so members
    // are re-fetched on a short timer instead of trusted forever.
    const cacheKey = `${guildId}:${userId}`;
    const cached = this.members.get(cacheKey);
    if (cached !== undefined && Date.now() - cached.at < MEMBER_CACHE_MS) {
      return cached.access === null
        ? null
        : {
            ...cached.access,
            voiceChannelId: this.voiceChannelOf(guild, userId),
          };
    }

    let access: MemberAccess | null = null;
    try {
      const member = await guild.members.fetch({ user: userId, force: true });
      access = accessFromMember(member);
    } catch {
      access = null;
    }

    if (this.members.size > 5000) {
      this.members.clear();
    }
    this.members.set(cacheKey, { at: Date.now(), access });
    return access;
  }

  public listVoiceChannels(guildId: string): VoiceChannelInfo[] {
    const guild = this.client.guilds.cache.get(guildId);
    if (guild === undefined) {
      return [];
    }

    return [...guild.channels.cache.values()]
      .filter(
        (channel): channel is VoiceChannel =>
          channel.type === ChannelType.GuildVoice,
      )
      .sort((left, right) => left.rawPosition - right.rawPosition)
      .map((channel) => describeChannel(guild, channel));
  }

  public getVoiceChannel(
    guildId: string,
    channelId: string,
  ): VoiceChannelInfo | null {
    const guild = this.client.guilds.cache.get(guildId);
    const channel = guild?.channels.cache.get(channelId);
    if (guild === undefined || channel?.type !== ChannelType.GuildVoice) {
      return null;
    }

    return describeChannel(guild, channel);
  }

  public listRoles(guildId: string): RoleInfo[] {
    const guild = this.client.guilds.cache.get(guildId);
    if (guild === undefined) {
      return [];
    }

    return [...guild.roles.cache.values()]
      .filter((role) => role.id !== guild.id && !role.managed)
      .sort((left, right) => right.position - left.position)
      .map((role) => ({
        id: role.id,
        name: role.name,
        color: role.color === 0 ? null : role.hexColor,
      }));
  }

  private voiceChannelOf(guild: Guild, userId: string): string | null {
    return guild.voiceStates.cache.get(userId)?.channelId ?? null;
  }
}
