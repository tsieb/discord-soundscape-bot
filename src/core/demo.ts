import { MemberAccess } from '../domain/permissions';
import {
  DiscordDirectory,
  GuildInfo,
  RoleInfo,
  VoiceChannelInfo,
} from './directory';

export const DEMO_GUILD_ID = 'demo';

/**
 * A pretend Discord server for `npm run demo`: lets the control room be run,
 * clicked through and tested end to end with no bot token and no Discord.
 */
export class DemoDirectory implements DiscordDirectory {
  public readonly channels: VoiceChannelInfo[] = [
    { id: 'vc-lounge', name: 'Lounge', joinable: true, listeners: 3 },
    { id: 'vc-games', name: 'Game Night', joinable: true, listeners: 0 },
    { id: 'vc-staff', name: 'Staff Only', joinable: false, listeners: 1 },
  ];

  public access: MemberAccess = {
    isAdmin: true,
    roleIds: ['role-dj'],
    voiceChannelId: 'vc-lounge',
    displayName: 'Demo',
  };

  public hasGuild(guildId: string): boolean {
    return guildId === DEMO_GUILD_ID;
  }

  public getGuild(guildId: string): GuildInfo | null {
    return this.hasGuild(guildId)
      ? { id: DEMO_GUILD_ID, name: 'Demo Server', iconUrl: null }
      : null;
  }

  public async getMemberAccess(guildId: string): Promise<MemberAccess | null> {
    return this.hasGuild(guildId) ? this.access : null;
  }

  public listVoiceChannels(guildId: string): VoiceChannelInfo[] {
    return this.hasGuild(guildId) ? this.channels : [];
  }

  public getVoiceChannel(
    guildId: string,
    channelId: string,
  ): VoiceChannelInfo | null {
    return (
      this.listVoiceChannels(guildId).find(
        (channel) => channel.id === channelId,
      ) ?? null
    );
  }

  public listRoles(guildId: string): RoleInfo[] {
    return this.hasGuild(guildId)
      ? [
          { id: 'role-dj', name: 'DJ', color: '#e8a33d' },
          { id: 'role-mods', name: 'Moderators', color: '#4fb286' },
          { id: 'role-regulars', name: 'Regulars', color: null },
        ]
      : [];
  }
}
