import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppConfig, loadConfig } from '../src/config';
import { openDatabase } from '../src/store/database';
import { WebSessionStore } from '../src/store/web-session-store';
import { DiscordOAuth } from '../src/web/auth';
import { createWebServer, WebServer } from '../src/web/server';
import { createHarness, GUILD, Harness } from './helpers/harness';

const fakeOAuth: DiscordOAuth = {
  exchangeCode: async (code) => {
    if (code !== 'good-code') {
      throw new Error('bad code');
    }
    return 'token-1';
  },
  fetchUser: async () => ({ id: 'u-1', username: 'Robin', avatarUrl: null }),
  fetchGuilds: async () => [
    { id: GUILD, name: 'Demo Server', icon: null, canManage: true },
    { id: 'elsewhere', name: 'No Bot Here', icon: null, canManage: true },
    { id: 'lurking', name: 'Just A Member', icon: null, canManage: false },
  ],
};

const HEADERS = { 'X-Soundscape': '1' };

let h: Harness;
let web: WebServer;

const start = (config: AppConfig): void => {
  web = createWebServer({
    config,
    service: h.service,
    directory: h.directory,
    sessions: new WebSessionStore(openDatabase(':memory:')),
    oauth: fakeOAuth,
    isReady: () => true,
  });
};

beforeEach(async () => {
  h = await createHarness();
});

afterEach(() => {
  web.close();
  h.cleanup();
});

describe('control room API (demo mode)', () => {
  beforeEach(() => {
    start(loadConfig({ DEMO_MODE: '1' }));
  });

  it('serves the app shell and health check', async () => {
    const page = await request(web.app).get('/g/demo').expect(200);
    expect(page.text).toContain('<div id="app"');
    expect(page.headers['content-security-policy']).toContain(
      "default-src 'self'",
    );
    await request(web.app).get('/healthz').expect(200, { ok: true });
    await request(web.app).get('/nope').expect(404);
  });

  it('returns the full state for a server', async () => {
    const { body } = await request(web.app)
      .get(`/api/guilds/${GUILD}/state`)
      .expect(200);
    expect(body.guild.name).toBe('Demo Server');
    expect(body.me).toMatchObject({
      level: 'admin',
      canControl: true,
      isAdmin: true,
    });
    expect(body.sounds.length).toBeGreaterThan(15);
    expect(body.sounds[0].path).toBeUndefined();
    expect(body.scenes.map((scene: { id: string }) => scene.id)).toContain(
      'rainy-night',
    );
    expect(body.voiceChannels).toHaveLength(3);
    expect(body.roles).toHaveLength(3);
  });

  it('rejects state changes that did not come from the page', async () => {
    await request(web.app).post(`/api/guilds/${GUILD}/pause`).expect(403);
    await request(web.app)
      .post(`/api/guilds/${GUILD}/pause`)
      .set(HEADERS)
      .set('Origin', 'https://evil.example')
      .expect(403);
  });

  it('runs a whole session: play, tune, scene, fire, pause, leave', async () => {
    const api = (method: 'post' | 'put' | 'patch', path: string) =>
      request(web.app)[method](`/api/guilds/${GUILD}${path}`).set(HEADERS);

    await api('post', '/play').send({ sceneId: 'rainy-night' }).expect(204);
    expect(h.service.getSessionSnapshot(GUILD)).toMatchObject({
      playing: true,
      channelId: 'vc-lounge',
    });

    await api('put', '/volume')
      .send({ volume: 0.8 })
      .expect(200, { volume: 0.8 });
    await api('patch', '/sounds/b:wind')
      .send({ enabled: true, volume: 0.4 })
      .expect(204);
    await api('put', '/pace').send({ preset: 'bursty' }).expect(200);
    await api('put', '/pace')
      .send({
        points: [
          { t: 10, d: 1 },
          { t: 20, d: 2 },
        ],
      })
      .expect(200);
    await api('put', '/pace')
      .send({ points: [{ t: 10, d: 1 }] })
      .expect(409);
    await api('post', '/scenes').send({ name: 'Storm' }).expect(201);
    await api('post', '/scenes/c-storm/apply').expect(204);
    await api('post', '/sounds/b:knock/fire').expect(204);
    await api('post', '/connect').send({ channelId: 'vc-staff' }).expect(409);
    await api('post', '/pause').expect(204);
    await api('post', '/leave').expect(204);
    await api('post', '/leave').expect(409);

    const { body } = await request(web.app).get(`/api/guilds/${GUILD}/state`);
    expect(body.settings).toMatchObject({ volume: 0.8, sceneId: 'c-storm' });
    expect(body.pace.preset).toBe('custom');
  });

  it('uploads, serves, renames and deletes a sound', async () => {
    const created = await request(web.app)
      .post(
        `/api/guilds/${GUILD}/sounds?name=door%20slam.wav&category=Spooky%20Stuff&kind=oneshot`,
      )
      .set(HEADERS)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('pretend-audio'))
      .expect(201);
    expect(created.body.name).toBe('door slam');
    const key = created.body.key as string;

    const audio = await request(web.app)
      .get(`/api/guilds/${GUILD}/sounds/${key}/audio`)
      .expect(200);
    expect(audio.headers['content-type']).toBe('audio/ogg');

    await request(web.app)
      .patch(`/api/guilds/${GUILD}/sounds/${key}`)
      .set(HEADERS)
      .send({ name: 'Slam' })
      .expect(204);
    const listed = h.service
      .listSounds(GUILD)
      .find((sound) => sound.key === key);
    expect(listed).toMatchObject({ name: 'Slam', category: 'spooky-stuff' });

    await request(web.app)
      .delete(`/api/guilds/${GUILD}/sounds/${key}`)
      .set(HEADERS)
      .expect(204);
    await request(web.app)
      .get(`/api/guilds/${GUILD}/sounds/${key}/audio`)
      .expect(404);
  });

  it('turns permission failures into 403s with a reason', async () => {
    h.directory.access = { ...h.directory.access, isAdmin: false, roleIds: [] };
    h.service.updateAccess(
      GUILD,
      { userId: 'a', name: 'A', level: 'admin' },
      { djRoleId: 'role-dj', controlMode: 'dj' },
    );
    const response = await request(web.app)
      .post(`/api/guilds/${GUILD}/play`)
      .set(HEADERS)
      .send({})
      .expect(403);
    expect(response.body.error).toMatch(/DJ role/);

    const { body } = await request(web.app)
      .get(`/api/guilds/${GUILD}/state`)
      .expect(200);
    expect(body.me).toMatchObject({ level: 'member', canControl: false });
    expect(body.roles).toEqual([]);
  });

  it('404s servers the bot is not in', async () => {
    await request(web.app).get('/api/guilds/123/state').expect(404);
  });
});

describe('Discord login', () => {
  beforeEach(() => {
    start(
      loadConfig({
        DISCORD_TOKEN: 't',
        CLIENT_ID: 'client-1',
        CLIENT_SECRET: 's',
        PUBLIC_URL: 'https://soundscape.test',
      }),
    );
  });

  it('keeps logged-out visitors out of server data', async () => {
    const me = await request(web.app).get('/api/me').expect(200);
    expect(me.body.user).toBeNull();
    expect(me.body.inviteUrl).toContain('client_id=client-1');
    await request(web.app).get(`/api/guilds/${GUILD}/state`).expect(401);
  });

  it('logs in through Discord and lists the right servers', async () => {
    const agent = request.agent(web.app);
    const login = await agent.get('/auth/login?next=/g/demo').expect(302);
    const authorize = new URL(login.headers.location);
    expect(authorize.hostname).toBe('discord.com');
    expect(authorize.searchParams.get('scope')).toBe('identify guilds');
    expect(authorize.searchParams.get('redirect_uri')).toBe(
      'https://soundscape.test/auth/callback',
    );
    const state = authorize.searchParams.get('state');
    const stateCookie = (login.headers['set-cookie'] as unknown as string[])[0];
    expect(stateCookie).toMatch(/HttpOnly; SameSite=Lax; Secure/);

    // supertest's agent will not send Secure cookies over plain HTTP, so the
    // cookie is replayed by hand.
    const cookieValue = stateCookie.split(';')[0];
    const callback = await request(web.app)
      .get(`/auth/callback?code=good-code&state=${state}`)
      .set('Cookie', cookieValue)
      .expect(302);
    expect(callback.headers.location).toBe('/g/demo');
    const session = (callback.headers['set-cookie'] as unknown as string[])
      .find(
        (cookie) =>
          cookie.startsWith('ss_sid=') && !cookie.includes('Max-Age=0'),
      )
      ?.split(';')[0] as string;

    const me = await request(web.app)
      .get('/api/me')
      .set('Cookie', session)
      .expect(200);
    expect(me.body.user).toMatchObject({ id: 'u-1', name: 'Robin' });
    expect(me.body.servers.map((server: { id: string }) => server.id)).toEqual([
      GUILD,
      'elsewhere',
    ]);
    expect(me.body.servers[0].installed).toBe(true);
    expect(me.body.servers[1].inviteUrl).toContain('guild_id=elsewhere');

    await request(web.app)
      .get(`/api/guilds/${GUILD}/state`)
      .set('Cookie', session)
      .expect(200);

    await request(web.app)
      .post('/auth/logout')
      .set('Cookie', session)
      .expect(204);
    await request(web.app)
      .get(`/api/guilds/${GUILD}/state`)
      .set('Cookie', session)
      .expect(401);
  });

  it('rejects a callback with the wrong state or a bad code', async () => {
    const login = await request(web.app).get('/auth/login').expect(302);
    const cookie = (
      login.headers['set-cookie'] as unknown as string[]
    )[0].split(';')[0];
    const state = new URL(login.headers.location).searchParams.get('state');

    const forged = await request(web.app)
      .get('/auth/callback?code=good-code&state=forged')
      .set('Cookie', cookie)
      .expect(302);
    expect(forged.headers.location).toBe('/?login=cancelled');

    const bad = await request(web.app)
      .get(`/auth/callback?code=bad&state=${state}`)
      .set('Cookie', cookie)
      .expect(302);
    expect(bad.headers.location).toBe('/?login=failed');
  });

  it('never redirects off-site after login', async () => {
    const login = await request(web.app)
      .get('/auth/login?next=//evil.example')
      .expect(302);
    const cookie = decodeURIComponent(
      (login.headers['set-cookie'] as unknown as string[])[0],
    );
    expect(cookie).toContain('|/;');
  });
});
