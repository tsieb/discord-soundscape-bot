import { randomBytes, timingSafeEqual } from 'node:crypto';
import { NextFunction, Request, Response, Router } from 'express';
import { AppConfig } from '../config';
import {
  WebGuildRef,
  WebSession,
  WebSessionStore,
} from '../store/web-session-store';
import * as logger from '../util/logger';

const SESSION_COOKIE = 'ss_sid';
const STATE_COOKIE = 'ss_oauth';
const SESSION_TTL_MS = 6 * 24 * 60 * 60 * 1000;
const GUILD_REFRESH_MS = 60_000;
const DISCORD_API = 'https://discord.com/api/v10';
const MANAGE_GUILD = 0x20n;
const ADMINISTRATOR = 0x8n;

export interface AuthedRequest extends Request {
  sessionId?: string;
  session?: WebSession;
}

/** The slice of Discord's OAuth API the control room needs. Swappable in tests. */
export interface DiscordOAuth {
  exchangeCode(code: string, redirectUri: string): Promise<string>;
  fetchUser(accessToken: string): Promise<{
    id: string;
    username: string;
    avatarUrl: string | null;
  }>;
  fetchGuilds(accessToken: string): Promise<WebGuildRef[]>;
}

export class OAuthExpiredError extends Error {
  constructor() {
    super('Discord login has expired.');
    this.name = 'OAuthExpiredError';
  }
}

interface RawGuild {
  id: string;
  name: string;
  icon: string | null;
  owner: boolean;
  permissions: string;
}

export const createDiscordOAuth = (config: AppConfig): DiscordOAuth => {
  const getJson = async <T>(path: string, accessToken: string): Promise<T> => {
    const response = await fetch(`${DISCORD_API}${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401) {
      throw new OAuthExpiredError();
    }

    if (!response.ok) {
      throw new Error(`Discord API ${path} answered ${response.status}.`);
    }

    return (await response.json()) as T;
  };

  return {
    exchangeCode: async (code, redirectUri) => {
      const response = await fetch(`${DISCORD_API}/oauth2/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`,
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        throw new Error(`Discord refused the login code (${response.status}).`);
      }

      const body = (await response.json()) as { access_token?: string };
      if (typeof body.access_token !== 'string') {
        throw new Error('Discord did not return an access token.');
      }

      return body.access_token;
    },
    fetchUser: async (accessToken) => {
      const user = await getJson<{
        id: string;
        username: string;
        global_name: string | null;
        avatar: string | null;
      }>('/users/@me', accessToken);
      return {
        id: user.id,
        username: user.global_name ?? user.username,
        avatarUrl:
          user.avatar === null
            ? null
            : `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`,
      };
    },
    fetchGuilds: async (accessToken) => {
      const guilds = await getJson<RawGuild[]>(
        '/users/@me/guilds',
        accessToken,
      );
      return guilds.map((guild) => {
        const permissions = BigInt(guild.permissions);
        return {
          id: guild.id,
          name: guild.name,
          icon:
            guild.icon === null
              ? null
              : `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=64`,
          canManage:
            guild.owner ||
            (permissions & MANAGE_GUILD) !== 0n ||
            (permissions & ADMINISTRATOR) !== 0n,
        };
      });
    },
  };
};

const readCookie = (request: Request, name: string): string | null => {
  const header = request.headers.cookie;
  if (header === undefined) {
    return null;
  }

  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator !== -1 && part.slice(0, separator).trim() === name) {
      return decodeURIComponent(part.slice(separator + 1).trim());
    }
  }

  return null;
};

const safeNextPath = (value: unknown): string => {
  if (typeof value !== 'string' || !/^\/(?!\/)[\w\-/]*$/.test(value)) {
    return '/';
  }

  return value;
};

const sameString = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

export interface Auth {
  readonly router: Router;
  /** Loads the session onto the request if there is one. Never rejects. */
  readonly attach: (
    request: AuthedRequest,
    response: Response,
    next: NextFunction,
  ) => void;
  /** Refresh the list of servers the person is in, at most once a minute. */
  refreshGuilds(
    request: AuthedRequest,
    force?: boolean,
  ): Promise<WebGuildRef[]>;
}

export const DEMO_SESSION: WebSession = {
  userId: 'demo-user',
  username: 'Demo',
  avatarUrl: null,
  accessToken: '',
  guilds: [],
  guildsFetchedAt: 0,
};

export const createAuth = (
  config: AppConfig,
  sessions: WebSessionStore,
  oauth: DiscordOAuth,
): Auth => {
  const secure = config.publicUrl.startsWith('https://');
  const redirectUri = `${config.publicUrl}/auth/callback`;
  const cookieFlags = `Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  const router = Router();

  const setCookie = (
    response: Response,
    name: string,
    value: string,
    maxAgeMs: number,
  ): void => {
    response.append(
      'Set-Cookie',
      `${name}=${encodeURIComponent(value)}; Max-Age=${Math.floor(maxAgeMs / 1000)}; ${cookieFlags}`,
    );
  };

  router.get('/auth/login', (request, response) => {
    if (config.demoMode) {
      response.redirect('/');
      return;
    }

    const state = randomBytes(16).toString('base64url');
    const next = safeNextPath(request.query.next);
    setCookie(response, STATE_COOKIE, `${state}|${next}`, 10 * 60_000);
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: config.clientId,
      scope: 'identify guilds',
      redirect_uri: redirectUri,
      state,
      prompt: 'none',
    });
    response.redirect(
      `https://discord.com/oauth2/authorize?${params.toString()}`,
    );
  });

  router.get('/auth/callback', async (request, response) => {
    const [expectedState, next] = (
      readCookie(request, STATE_COOKIE) ?? '|/'
    ).split('|');
    setCookie(response, STATE_COOKIE, '', 0);

    const { code, state } = request.query;
    if (
      typeof code !== 'string' ||
      typeof state !== 'string' ||
      expectedState === '' ||
      !sameString(state, expectedState)
    ) {
      // Declined on Discord's side, or a stale tab. Either way, back to the start.
      response.redirect('/?login=cancelled');
      return;
    }

    try {
      const accessToken = await oauth.exchangeCode(code, redirectUri);
      const [user, guilds] = await Promise.all([
        oauth.fetchUser(accessToken),
        oauth.fetchGuilds(accessToken),
      ]);
      const sessionId = sessions.create(
        {
          userId: user.id,
          username: user.username,
          avatarUrl: user.avatarUrl,
          accessToken,
          guilds,
          guildsFetchedAt: Date.now(),
        },
        SESSION_TTL_MS,
      );
      setCookie(response, SESSION_COOKIE, sessionId, SESSION_TTL_MS);
      response.redirect(safeNextPath(next));
    } catch (error: unknown) {
      logger.warn(`Login failed: ${String(error)}`);
      response.redirect('/?login=failed');
    }
  });

  router.post('/auth/logout', (request: AuthedRequest, response) => {
    const sessionId = readCookie(request, SESSION_COOKIE);
    if (sessionId !== null) {
      sessions.delete(sessionId);
    }

    setCookie(response, SESSION_COOKIE, '', 0);
    response.status(204).end();
  });

  const attach: Auth['attach'] = (request, _response, next) => {
    if (config.demoMode) {
      request.sessionId = 'demo';
      request.session = DEMO_SESSION;
      next();
      return;
    }

    const sessionId = readCookie(request, SESSION_COOKIE);
    if (sessionId !== null) {
      const session = sessions.get(sessionId);
      if (session !== null) {
        request.sessionId = sessionId;
        request.session = session;
      }
    }

    next();
  };

  const refreshGuilds: Auth['refreshGuilds'] = async (
    request,
    force = false,
  ) => {
    const session = request.session;
    if (
      session === undefined ||
      request.sessionId === undefined ||
      config.demoMode
    ) {
      return session?.guilds ?? [];
    }

    if (!force && Date.now() - session.guildsFetchedAt < GUILD_REFRESH_MS) {
      return session.guilds;
    }

    try {
      session.guilds = await oauth.fetchGuilds(session.accessToken);
      session.guildsFetchedAt = Date.now();
      sessions.update(request.sessionId, session);
    } catch (error: unknown) {
      if (error instanceof OAuthExpiredError) {
        sessions.delete(request.sessionId);
        throw error;
      }

      // Discord is rate limiting or briefly down: the cached list will do.
      logger.debug(`Could not refresh guild list: ${String(error)}`);
    }

    return session.guilds;
  };

  return { router, attach, refreshGuilds };
};
