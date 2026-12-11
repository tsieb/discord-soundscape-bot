import { describe, expect, it } from 'vitest';
import {
  canManageSounds,
  MemberAccess,
  PermissionError,
  requireAdmin,
  requireControl,
  resolveAccessLevel,
} from '../src/domain/permissions';

const person = (overrides: Partial<MemberAccess> = {}): MemberAccess => ({
  isAdmin: false,
  roleIds: [],
  voiceChannelId: null,
  displayName: 'Someone',
  ...overrides,
});

describe('access levels', () => {
  it('makes admins admins whatever the settings say', () => {
    expect(
      resolveAccessLevel(person({ isAdmin: true }), {
        controlMode: 'dj',
        djRoleId: null,
      }),
    ).toBe('admin');
  });

  it('lets everyone control when control is open', () => {
    expect(
      resolveAccessLevel(person(), { controlMode: 'everyone', djRoleId: null }),
    ).toBe('controller');
  });

  it('limits control to the DJ role when asked', () => {
    const settings = { controlMode: 'dj' as const, djRoleId: 'r1' };
    expect(resolveAccessLevel(person({ roleIds: ['r1'] }), settings)).toBe(
      'controller',
    );
    expect(resolveAccessLevel(person({ roleIds: ['r2'] }), settings)).toBe(
      'member',
    );
  });

  it('gates sound management on the upload mode', () => {
    expect(canManageSounds('controller', { uploadMode: 'admins' })).toBe(false);
    expect(canManageSounds('controller', { uploadMode: 'controllers' })).toBe(
      true,
    );
    expect(canManageSounds('member', { uploadMode: 'controllers' })).toBe(
      false,
    );
    expect(canManageSounds('admin', { uploadMode: 'admins' })).toBe(true);
  });

  it('throws readable errors', () => {
    const viewer = { userId: 'u', name: 'U', level: 'member' as const };
    expect(() => requireControl(viewer)).toThrow(PermissionError);
    expect(() => requireAdmin({ ...viewer, level: 'controller' })).toThrow(
      /Manage Server/,
    );
  });
});
