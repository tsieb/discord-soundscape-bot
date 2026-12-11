import { MemberAccess } from '../domain/permissions';

export interface GuildInfo {
  readonly id: string;
  readonly name: string;
  readonly iconUrl: string | null;
}

export interface VoiceChannelInfo {
  readonly id: string;
  readonly name: string;
  /** Whether the bot may view, connect and speak there. */
  readonly joinable: boolean;
  /** People in the channel, not counting bots. */
  readonly listeners: number;
}

export interface RoleInfo {
  readonly id: string;
  readonly name: string;
  readonly color: string | null;
}

/**
 * What the core needs to know about Discord servers. The real implementation
 * reads the gateway cache; tests and demo mode supply a fake.
 */
export interface DiscordDirectory {
  hasGuild(guildId: string): boolean;
  getGuild(guildId: string): GuildInfo | null;
  getMemberAccess(
    guildId: string,
    userId: string,
  ): Promise<MemberAccess | null>;
  listVoiceChannels(guildId: string): VoiceChannelInfo[];
  getVoiceChannel(guildId: string, channelId: string): VoiceChannelInfo | null;
  listRoles(guildId: string): RoleInfo[];
}
