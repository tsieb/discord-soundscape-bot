import { AccessLevel, Actor, GuildSettings } from '../types';

/** What Discord tells us about a member, independent of how we learned it. */
export interface MemberAccess {
  readonly isAdmin: boolean;
  readonly roleIds: readonly string[];
  readonly voiceChannelId: string | null;
  readonly displayName: string;
}

export class PermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermissionError';
  }
}

/**
 * Three levels, the same everywhere (slash commands, panel buttons, web):
 * - admin: has Manage Server. Can change who is allowed to do what.
 * - controller: can run the soundscape (play, pause, volume, scenes, mix).
 * - member: can look, not touch.
 */
export const resolveAccessLevel = (
  access: MemberAccess,
  settings: Pick<GuildSettings, 'controlMode' | 'djRoleId'>,
): AccessLevel => {
  if (access.isAdmin) {
    return 'admin';
  }

  if (settings.controlMode === 'everyone') {
    return 'controller';
  }

  if (
    settings.djRoleId !== null &&
    access.roleIds.includes(settings.djRoleId)
  ) {
    return 'controller';
  }

  return 'member';
};

export const canControl = (level: AccessLevel): boolean => {
  return level !== 'member';
};

export const canManageSounds = (
  level: AccessLevel,
  settings: Pick<GuildSettings, 'uploadMode'>,
): boolean => {
  if (level === 'admin') {
    return true;
  }

  return level === 'controller' && settings.uploadMode === 'controllers';
};

export const requireControl = (actor: Actor): void => {
  if (canControl(actor.level)) {
    return;
  }

  throw new PermissionError(
    'Only members with the DJ role can control the soundscape on this server.',
  );
};

export const requireSoundManager = (
  actor: Actor,
  settings: Pick<GuildSettings, 'uploadMode'>,
): void => {
  if (canManageSounds(actor.level, settings)) {
    return;
  }

  throw new PermissionError(
    settings.uploadMode === 'admins'
      ? 'Only server admins can add or remove sounds on this server.'
      : 'You need permission to control the soundscape before you can manage its sounds.',
  );
};

export const requireAdmin = (actor: Actor): void => {
  if (actor.level === 'admin') {
    return;
  }

  throw new PermissionError('That needs the Manage Server permission.');
};
