import { timingSafeEqual } from 'node:crypto';
import { createServer, Server } from 'node:http';
import path from 'node:path';
import express, { Express, NextFunction, Request, Response } from 'express';
import { AppConfig } from '../config';
import { DiscordDirectory } from '../core/directory';
import { isUserError, SoundscapeService } from '../core/soundscape-service';
import { PermissionError } from '../domain/permissions';
import { inviteUrl } from '../discord/client';
import { WebSessionStore } from '../store/web-session-store';
import { Actor, CurvePoint, SoundKind, SoundMix } from '../types';
import * as logger from '../util/logger';
import {
  AuthedRequest,
  createAuth,
  DiscordOAuth,
  OAuthExpiredError,
} from './auth';
import { GuildStream } from './sse';

const PUBLIC_DIRECTORY = path.resolve(__dirname, 'public');
const MUTATIONS_PER_MINUTE = 240;
const MAX_STREAMS_PER_SESSION = 6;

export interface WebDependencies {
  readonly config: AppConfig;
  readonly service: SoundscapeService;
  readonly directory: DiscordDirectory;
  readonly sessions: WebSessionStore;
  readonly oauth: DiscordOAuth;
  /** Whether the bot's gateway connection is up; reported by /healthz. */
  readonly isReady: () => boolean;
  /** Hands an HTTP-delivered Discord interaction to the bot. */
  readonly ingestInteraction?: (
    payload: unknown,
    alreadyDeferred: boolean,
  ) => void;
}

export interface WebServer {
  readonly app: Express;
  listen(port: number, callback: () => void): Server;
  close(): void;
}

interface GuildRequest extends AuthedRequest {
  guildId?: string;
  actor?: Actor;
  voiceChannelId?: string | null;
}

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

const body = (request: Request): Record<string, unknown> => {
  return isRecord(request.body) ? request.body : {};
};

const param = (request: Request, name: string): string => {
  const value = request.params[name];
  return Array.isArray(value) ? value[0] : value;
};

type Handler = (
  request: GuildRequest,
  response: Response,
) => Promise<void> | void;

/** Express 5 forwards rejected promises already; this just narrows the type. */
const route = (handler: Handler) => {
  return async (request: Request, response: Response): Promise<void> => {
    await handler(request as GuildRequest, response);
  };
};

export const createWebServer = (dependencies: WebDependencies): WebServer => {
  const { config, service, directory, sessions, oauth } = dependencies;
  const app = express();
  const auth = createAuth(config, sessions, oauth);
  const streams = new Map<string, Set<GuildStream>>();
  const mutationCounts = new Map<
    string,
    { windowStart: number; count: number }
  >();
  const publicOrigin = new URL(config.publicUrl).origin;

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_request, response, next) => {
    response.set({
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' https://cdn.discordapp.com data:; media-src 'self' blob:; style-src 'self'; font-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
    });
    next();
  });

  app.get('/healthz', (_request, response) => {
    const ready = dependencies.isReady();
    response.status(ready ? 200 : 503).json({ ok: ready });
  });

  // ------------------------------------------------------------- internal
  // Used only by the wake Lambda and the host's idle timer in an on-demand
  // deployment. Disabled unless INTERNAL_SECRET is set.

  let lastActiveAt = Date.now();
  const touch = (): void => {
    lastActiveAt = Date.now();
  };
  service.on('change', touch);

  const internal = express.Router();
  internal.use((request, response, next) => {
    const given = Buffer.from(
      String(request.headers['x-internal-secret'] ?? ''),
    );
    const expected = Buffer.from(config.internalSecret ?? '');
    if (
      config.internalSecret === null ||
      given.length !== expected.length ||
      !timingSafeEqual(given, expected)
    ) {
      response.status(404).type('text/plain').send('Not found');
      return;
    }

    next();
  });

  internal.post(
    '/interactions',
    express.json({ limit: '256kb' }),
    (request, response) => {
      if (
        !dependencies.isReady() ||
        dependencies.ingestInteraction === undefined
      ) {
        response.status(503).json({ error: 'Still connecting to Discord.' });
        return;
      }

      touch();
      response.status(202).end();
      try {
        dependencies.ingestInteraction(
          request.body,
          request.headers['x-already-deferred'] === '1',
        );
      } catch (error: unknown) {
        logger.error('Could not process a forwarded interaction.', error);
      }
    },
  );

  internal.get('/idle', (_request, response) => {
    const busy = service.sessionCount > 0 || streams.size > 0;
    if (busy) {
      touch();
    }

    response.json({
      busy,
      idleSeconds: Math.floor((Date.now() - lastActiveAt) / 1000),
    });
  });

  app.use('/internal', internal);

  app.use(auth.attach);
  app.use(auth.router);

  // ------------------------------------------------------------------- API

  const api = express.Router();

  // Anything that changes state must come from our own page: a custom header
  // cannot be sent cross-site without a CORS preflight, which we never grant.
  api.use((request: AuthedRequest, _response, next) => {
    if (request.method === 'GET') {
      next();
      return;
    }

    const origin = request.headers.origin;
    if (
      request.headers['x-soundscape'] !== '1' ||
      (origin !== undefined && origin !== publicOrigin)
    ) {
      next(
        new HttpError(403, 'This request did not come from the control room.'),
      );
      return;
    }

    touch();
    const key = request.sessionId ?? request.ip ?? 'anonymous';
    const now = Date.now();
    const bucket = mutationCounts.get(key);
    if (bucket === undefined || now - bucket.windowStart > 60_000) {
      mutationCounts.set(key, { windowStart: now, count: 1 });
    } else if ((bucket.count += 1) > MUTATIONS_PER_MINUTE) {
      next(new HttpError(429, 'Slow down a little. Try again in a minute.'));
      return;
    }

    next();
  });

  api.get(
    '/me',
    route(async (request, response) => {
      if (request.session === undefined) {
        response.json({
          user: null,
          demo: config.demoMode,
          inviteUrl: inviteUrl(config.clientId),
        });
        return;
      }

      let guilds;
      try {
        guilds = await auth.refreshGuilds(request);
      } catch (error: unknown) {
        if (error instanceof OAuthExpiredError) {
          response.json({
            user: null,
            demo: false,
            inviteUrl: inviteUrl(config.clientId),
          });
          return;
        }

        throw error;
      }

      const servers = config.demoMode
        ? [
            {
              id: 'demo',
              name: 'Demo Server',
              icon: null,
              installed: true,
              canManage: true,
            },
          ]
        : guilds
            .map((guild) => ({
              ...guild,
              installed: directory.hasGuild(guild.id),
            }))
            .filter((guild) => guild.installed || guild.canManage)
            .map((guild) => ({
              ...guild,
              inviteUrl: guild.installed
                ? undefined
                : inviteUrl(config.clientId, guild.id),
            }));

      response.json({
        user: {
          id: request.session.userId,
          name: request.session.username,
          avatarUrl: request.session.avatarUrl,
        },
        demo: config.demoMode,
        inviteUrl: inviteUrl(config.clientId),
        servers,
      });
    }),
  );

  const guild = express.Router({ mergeParams: true });

  guild.use(
    async (request: GuildRequest, _response: Response, next: NextFunction) => {
      if (request.session === undefined) {
        throw new HttpError(401, 'Log in with Discord to continue.');
      }

      const guildId = param(request, 'guildId');
      if (!directory.hasGuild(guildId)) {
        throw new HttpError(404, 'Soundscape is not in that server.');
      }

      const access = await directory.getMemberAccess(
        guildId,
        request.session.userId,
      );
      if (access === null) {
        throw new HttpError(404, 'You are not a member of that server.');
      }

      request.guildId = guildId;
      request.actor = service.actorFor(guildId, request.session.userId, access);
      request.voiceChannelId = access.voiceChannelId;
      next();
    },
  );

  const ctx = (request: GuildRequest): { guildId: string; actor: Actor } => {
    if (request.guildId === undefined || request.actor === undefined) {
      throw new HttpError(401, 'Log in with Discord to continue.');
    }

    return { guildId: request.guildId, actor: request.actor };
  };

  guild.get(
    '/state',
    route((request, response) => {
      const { guildId, actor } = ctx(request);
      response.json(
        service.getState(guildId, actor, request.voiceChannelId ?? null),
      );
    }),
  );

  guild.get(
    '/events',
    route((request, response) => {
      const { guildId } = ctx(request);
      const key = request.sessionId ?? 'anonymous';
      const open = streams.get(key) ?? new Set<GuildStream>();
      if (open.size >= MAX_STREAMS_PER_SESSION) {
        throw new HttpError(429, 'Too many control room tabs are open.');
      }

      const stream = new GuildStream(response, service, guildId);
      open.add(stream);
      streams.set(key, open);
      response.on('close', () => {
        open.delete(stream);
        if (open.size === 0) {
          streams.delete(key);
        }
      });
    }),
  );

  guild.post(
    '/play',
    route(async (request, response) => {
      const { guildId, actor } = ctx(request);
      const { channelId, sceneId } = body(request);
      await service.play(guildId, actor, {
        channelId:
          typeof channelId === 'string' ? channelId : request.voiceChannelId,
        sceneId: typeof sceneId === 'string' ? sceneId : undefined,
      });
      response.status(204).end();
    }),
  );

  guild.post(
    '/connect',
    route(async (request, response) => {
      const { guildId, actor } = ctx(request);
      const { channelId } = body(request);
      if (typeof channelId !== 'string') {
        throw new HttpError(400, 'Choose a voice channel to join.');
      }

      await service.connect(guildId, actor, channelId);
      response.status(204).end();
    }),
  );

  guild.post(
    '/pause',
    route((request, response) => {
      const { guildId, actor } = ctx(request);
      service.pause(guildId, actor);
      response.status(204).end();
    }),
  );

  guild.post(
    '/leave',
    route((request, response) => {
      const { guildId, actor } = ctx(request);
      service.leave(guildId, actor);
      response.status(204).end();
    }),
  );

  guild.put(
    '/volume',
    route((request, response) => {
      const { guildId, actor } = ctx(request);
      const volume = service.setVolume(
        guildId,
        actor,
        Number(body(request).volume),
      );
      response.json({ volume });
    }),
  );

  guild.put(
    '/pace',
    route((request, response) => {
      const { guildId, actor } = ctx(request);
      const { preset, points } = body(request);
      if (typeof preset === 'string') {
        service.setPace(guildId, actor, { preset });
      } else if (Array.isArray(points)) {
        service.setPace(guildId, actor, {
          points: points.map((point): CurvePoint => {
            const entry = isRecord(point) ? point : {};
            return { t: Number(entry.t), d: Number(entry.d) };
          }),
        });
      } else {
        throw new HttpError(
          400,
          'Send either a preset name or a list of points.',
        );
      }

      response.json(service.getPaceView(guildId));
    }),
  );

  guild.patch(
    '/access',
    route((request, response) => {
      const { guildId, actor } = ctx(request);
      const input = body(request);
      response.json(
        service.updateAccess(guildId, actor, {
          controlMode:
            input.controlMode === 'dj' || input.controlMode === 'everyone'
              ? input.controlMode
              : undefined,
          djRoleId:
            typeof input.djRoleId === 'string' || input.djRoleId === null
              ? input.djRoleId
              : undefined,
          uploadMode:
            input.uploadMode === 'admins' || input.uploadMode === 'controllers'
              ? input.uploadMode
              : undefined,
          stayWhenEmpty:
            typeof input.stayWhenEmpty === 'boolean'
              ? input.stayWhenEmpty
              : undefined,
        }),
      );
    }),
  );

  guild.post(
    '/scenes',
    route((request, response) => {
      const { guildId, actor } = ctx(request);
      const { name } = body(request);
      const scene = service.saveScene(
        guildId,
        actor,
        typeof name === 'string' ? name : '',
      );
      response.status(201).json({ id: scene.id, name: scene.name });
    }),
  );

  guild.post(
    '/scenes/:sceneId/apply',
    route((request, response) => {
      const { guildId, actor } = ctx(request);
      service.applyScene(guildId, actor, param(request, 'sceneId'));
      response.status(204).end();
    }),
  );

  guild.delete(
    '/scenes/:sceneId',
    route((request, response) => {
      const { guildId, actor } = ctx(request);
      service.deleteScene(guildId, actor, param(request, 'sceneId'));
      response.status(204).end();
    }),
  );

  guild.post(
    '/sounds',
    express.raw({ type: () => true, limit: config.limits.maxUploadBytes }),
    route(async (request, response) => {
      const { guildId, actor } = ctx(request);
      if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
        throw new HttpError(400, 'No file arrived. Try the upload again.');
      }

      const { name, category, kind } = request.query;
      const sound = await service.addSound(guildId, actor, {
        name: typeof name === 'string' && name !== '' ? name : 'Untitled',
        category:
          typeof category === 'string' && category !== ''
            ? category
            : undefined,
        kind: kind === 'loop' ? 'loop' : 'oneshot',
        data: request.body,
      });
      response.status(201).json({ key: sound.key, name: sound.name });
    }),
  );

  guild.patch(
    '/sounds/:key',
    route((request, response) => {
      const { guildId, actor } = ctx(request);
      const key = param(request, 'key');
      const input = body(request);

      const mixPatch: Partial<SoundMix> = {};
      if (typeof input.enabled === 'boolean') {
        mixPatch.enabled = input.enabled;
      }
      if (typeof input.volume === 'number') {
        mixPatch.volume = input.volume;
      }
      if (typeof input.weight === 'number') {
        mixPatch.weight = input.weight;
      }

      const hasEdit =
        typeof input.name === 'string' ||
        typeof input.category === 'string' ||
        input.kind === 'loop' ||
        input.kind === 'oneshot';
      if (hasEdit) {
        service.editSound(guildId, actor, key, {
          name: typeof input.name === 'string' ? input.name : undefined,
          category:
            typeof input.category === 'string' ? input.category : undefined,
          kind:
            input.kind === 'loop' || input.kind === 'oneshot'
              ? (input.kind as SoundKind)
              : undefined,
        });
      }

      if (Object.keys(mixPatch).length > 0) {
        service.tuneSound(guildId, actor, key, mixPatch);
      } else if (!hasEdit) {
        throw new HttpError(400, 'Nothing to change.');
      }

      response.status(204).end();
    }),
  );

  guild.delete(
    '/sounds/:key',
    route(async (request, response) => {
      const { guildId, actor } = ctx(request);
      await service.removeSound(guildId, actor, param(request, 'key'));
      response.status(204).end();
    }),
  );

  guild.post(
    '/sounds/:key/fire',
    route(async (request, response) => {
      const { guildId, actor } = ctx(request);
      await service.fire(
        guildId,
        actor,
        param(request, 'key'),
        request.voiceChannelId ?? null,
      );
      response.status(204).end();
    }),
  );

  guild.get(
    '/sounds/:key/audio',
    route((request, response) => {
      const { guildId } = ctx(request);
      const sound = service.getSoundFile(guildId, param(request, 'key'));
      if (sound === undefined) {
        throw new HttpError(404, 'That sound is gone.');
      }

      response.set({
        'Content-Type': 'audio/ogg',
        'Cache-Control': 'private, max-age=3600',
      });
      response.sendFile(sound.path);
    }),
  );

  api.use('/guilds/:guildId', express.json({ limit: '64kb' }), guild);

  api.use((_request, _response, next) => {
    next(new HttpError(404, 'No such endpoint.'));
  });

  api.use(
    (
      error: unknown,
      _request: Request,
      response: Response,
      next: NextFunction,
    ) => {
      if (response.headersSent) {
        next(error);
        return;
      }

      if (error instanceof HttpError) {
        response.status(error.status).json({ error: error.message });
        return;
      }

      if (error instanceof PermissionError) {
        response.status(403).json({ error: error.message });
        return;
      }

      if (isUserError(error)) {
        response.status(409).json({ error: error.message });
        return;
      }

      if (isRecord(error) && error.type === 'entity.too.large') {
        response.status(413).json({
          error: `That file is too big. The limit is ${Math.round(config.limits.maxUploadBytes / 1024 / 1024)} MB.`,
        });
        return;
      }

      logger.error('API request failed.', error);
      response.status(500).json({ error: 'Something went wrong on our side.' });
    },
  );

  app.use('/api', api);

  // ---------------------------------------------------------------- static

  // Fonts are served from their npm packages, so nothing loads from a third party.
  for (const font of ['bricolage-grotesque', 'onest']) {
    const files = path.join(
      path.dirname(
        require.resolve(`@fontsource-variable/${font}/package.json`),
      ),
      'files',
    );
    app.use(
      `/fonts/${font}`,
      express.static(files, { immutable: true, maxAge: '365d' }),
    );
  }

  app.use(
    express.static(PUBLIC_DIRECTORY, {
      index: false,
      setHeaders: (response, filePath) => {
        response.set(
          'Cache-Control',
          filePath.endsWith('.woff2')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        );
      },
    }),
  );

  app.get(['/', '/g/:guildId'], (_request, response) => {
    response.set('Cache-Control', 'no-cache');
    response.sendFile(path.join(PUBLIC_DIRECTORY, 'index.html'));
  });

  app.use((_request, response) => {
    response.status(404).type('text/plain').send('Not found');
  });

  const pruneTimer = setInterval(() => {
    sessions.prune();
    mutationCounts.clear();
  }, 10 * 60_000);
  pruneTimer.unref();

  const server = createServer(app);

  return {
    app,
    listen: (port, callback) => server.listen(port, callback),
    close: (): void => {
      clearInterval(pruneTimer);
      for (const open of streams.values()) {
        for (const stream of open) {
          stream.close();
        }
      }
      streams.clear();
      server.close();
      server.closeAllConnections();
    },
  };
};
