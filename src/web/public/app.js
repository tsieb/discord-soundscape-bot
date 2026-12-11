import { createCurveEditor } from './curve-editor.js';
import { createTape } from './tape.js';

const app = document.getElementById('app');
const toasts = document.getElementById('toasts');

const ICONS = {
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5Z"/></svg>',
  pause:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="4" width="5" height="16" rx="1.2"/><rect x="14" y="4" width="5" height="16" rx="1.2"/></svg>',
  ear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="2.5" y="14" width="4.5" height="7" rx="1.5"/><rect x="17" y="14" width="4.5" height="7" rx="1.5"/></svg>',
  fire: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5h3.5L13 19V5L7.5 9.5H4Z" fill="currentColor"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/></svg>',
  trash:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l1 13h9l1-13"/></svg>',
  pencil:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20l1-4.5L16.5 4a2 2 0 0 1 3 3L8 18.5 4 20Z"/></svg>',
};

const FREQUENCIES = [
  [0.25, 'Rarely'],
  [0.5, 'Less often'],
  [1, 'Normal'],
  [2, 'More often'],
  [4, 'Constantly'],
];

const state = {
  me: null,
  guildId: null,
  data: null,
  filter: '',
  uploads: [],
  uploadKind: 'oneshot',
  events: null,
  pointerDown: false,
  deferred: new Set(),
};

let tape = null;
let curve = null;
let preview = null;

// ------------------------------------------------------------------ helpers

const esc = (value) =>
  String(value).replace(/[&<>"']/g, (char) => {
    return {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[char];
  });

const toast = (message, kind = 'info') => {
  const node = document.createElement('div');
  node.className = `toast${kind === 'error' ? ' error' : ''}`;
  node.textContent = message;
  toasts.append(node);
  setTimeout(() => node.remove(), kind === 'error' ? 7000 : 3500);
};

const api = async (path, options = {}) => {
  const headers = { 'X-Soundscape': '1', ...(options.headers ?? {}) };
  let body = options.body;
  if (body !== undefined && !(body instanceof Blob)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }

  const response = await fetch(`/api${path}`, { ...options, headers, body });
  if (response.status === 401) {
    location.href = `/auth/login?next=${encodeURIComponent(location.pathname)}`;
    throw new Error('Logging in…');
  }

  if (!response.ok) {
    let message = 'That did not work. Try again.';
    try {
      message = (await response.json()).error ?? message;
    } catch {
      // Not JSON; keep the generic message.
    }
    throw new Error(message);
  }

  return response.status === 204 ? null : response.json();
};

const guildApi = (path, options) =>
  api(`/guilds/${state.guildId}${path}`, options);

/** Run an action; show why if it fails. Returns true on success. */
const attempt = async (work) => {
  try {
    await work();
    return true;
  } catch (error) {
    toast(error.message, 'error');
    return false;
  }
};

const formatDuration = (ms) => {
  const seconds = ms / 1000;
  if (seconds < 60) {
    return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  }
  return `${Math.floor(seconds / 60)}m ${String(Math.round(seconds % 60)).padStart(2, '0')}s`;
};

const formatClock = (ms) => {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const formatAgo = (timestamp) => {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) {
    return seconds < 5 ? 'just now' : `${seconds}s ago`;
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)} min ago`;
  }
  return `${Math.floor(seconds / 3600)} h ago`;
};

const throttle = (work, wait) => {
  let timer = null;
  let pending = null;
  return (...args) => {
    pending = args;
    if (timer !== null) {
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      work(...pending);
    }, wait);
  };
};

// Rebuilding a list under someone's finger would yank the slider away, so
// re-renders that arrive mid-drag wait until the pointer is released.
document.addEventListener('pointerdown', () => {
  state.pointerDown = true;
});
const flushDeferred = () => {
  const waiting = [...state.deferred];
  state.deferred.clear();
  for (const render of waiting) {
    render();
  }
};

document.addEventListener('pointerup', () => {
  state.pointerDown = false;
  flushDeferred();
});
document.addEventListener('focusout', (event) => {
  if (event.target?.tagName === 'SELECT') {
    setTimeout(flushDeferred, 0);
  }
});

const whenIdle = (render) => {
  const active = document.activeElement;
  const dragging = state.pointerDown && active?.type === 'range';
  // An open dropdown closes if its element is replaced, so wait for it too.
  const choosing = active?.tagName === 'SELECT' && active.id === 'channel';
  if (dragging || choosing) {
    state.deferred.add(render);
  } else {
    render();
  }
};

// ------------------------------------------------------------------- shell

const topbar = () => {
  const { me } = state;
  const servers = (me.servers ?? []).filter((server) => server.installed);
  const switcher =
    state.guildId !== null && servers.length > 1
      ? `<label class="visually-hidden" for="server-switch">Server</label>
         <select id="server-switch">
           ${servers
             .map(
               (server) =>
                 `<option value="${esc(server.id)}"${server.id === state.guildId ? ' selected' : ''}>${esc(server.name)}</option>`,
             )
             .join('')}
         </select>`
      : '';
  const who =
    me.user === null
      ? ''
      : `<span class="who">${
          me.user.avatarUrl
            ? `<img src="${esc(me.user.avatarUrl)}" alt="" />`
            : ''
        }${esc(me.user.name)}</span>
        ${me.demo ? '' : '<button class="btn btn-small" id="logout" type="button">Log out</button>'}`;

  return `
    <header class="topbar">
      <a class="brand" href="/"><img src="/icon.svg" alt="" />Soundscape</a>
      ${switcher}
      <span class="spacer"></span>
      ${who}
    </header>
    ${
      me.demo
        ? '<div class="banner">Demo mode. Nothing here reaches Discord, and the audio plays to nobody.</div>'
        : ''
    }`;
};

const bindTopbar = () => {
  document
    .getElementById('server-switch')
    ?.addEventListener('change', (event) => {
      location.href = `/g/${event.target.value}`;
    });
  document.getElementById('logout')?.addEventListener('click', async () => {
    await fetch('/auth/logout', {
      method: 'POST',
      headers: { 'X-Soundscape': '1' },
    });
    location.href = '/';
  });
};

const renderLanding = () => {
  const failed = new URLSearchParams(location.search).get('login');
  app.innerHTML = `
    ${topbar()}
    <div class="landing-wrap">
      <main class="landing">
        <div>
          <h1>Sound for the silence in your voice channel.</h1>
          <p class="lede">
            Soundscape sits in a Discord voice channel and plays looping
            background beds, plus single sounds that land when nobody expects
            them. You choose the mood, the pace and the sounds.
          </p>
          <div class="actions">
            <a class="btn btn-primary" href="/auth/login?next=${encodeURIComponent(location.pathname)}">Log in with Discord</a>
            <a class="btn" href="${esc(state.me.inviteUrl)}">Add Soundscape to a server</a>
          </div>
          ${failed ? '<p class="lede small">The Discord login did not finish. Try it again.</p>' : ''}
        </div>
        <ol class="how">
          <li><div><strong>Add it to your server</strong>It asks only to see channels, connect and speak.</div></li>
          <li><div><strong>Join a voice channel and type /play</strong>It starts with long silences and sudden sounds.</div></li>
          <li><div><strong>Open this control room</strong>Switch scenes, mix sounds, upload your own, and draw the pace.</div></li>
        </ol>
      </main>
    </div>`;
  bindTopbar();
};

const renderPicker = () => {
  const servers = state.me.servers ?? [];
  const installed = servers.filter((server) => server.installed);
  const addable = servers.filter((server) => !server.installed);
  const card = (server, href, note) => `
    <li>
      <a class="server" href="${esc(href)}">
        ${
          server.icon
            ? `<img src="${esc(server.icon)}" alt="" />`
            : `<span class="initial">${esc(server.name.slice(0, 1).toUpperCase())}</span>`
        }
        <span><span class="server-name">${esc(server.name)}</span><br /><span class="muted small">${note}</span></span>
      </a>
    </li>`;

  app.innerHTML = `
    ${topbar()}
    <main class="picker">
      <section>
        <header><h1>Choose a server</h1></header>
        ${
          installed.length > 0
            ? `<ul class="servers">${installed.map((server) => card(server, `/g/${server.id}`, 'Open the control room')).join('')}</ul>`
            : '<p class="empty">Soundscape is not in any of your servers yet. Add it to one below, or ask an admin to.</p>'
        }
      </section>
      ${
        addable.length > 0
          ? `<section>
               <header><h2>Add Soundscape to another server</h2><p>You can manage these.</p></header>
               <ul class="servers">${addable.map((server) => card(server, server.inviteUrl, 'Add to this server')).join('')}</ul>
             </section>`
          : ''
      }
    </main>`;
  bindTopbar();
};

// ------------------------------------------------------------ control room

const renderRoom = () => {
  app.innerHTML = `
    ${topbar()}
    <div class="stage">
      <div class="stage-inner">
        <div class="transport" id="transport"></div>
        <div class="tape">
          <canvas id="tape" role="img" aria-label="Timeline of recent and upcoming sounds"></canvas>
          <div class="tape-legend" id="tape-legend"></div>
        </div>
      </div>
    </div>
    <main class="desk">
      <div>
        <div id="notice"></div>
        <section id="scenes"></section>
        <section id="beds"></section>
        <section id="sounds"></section>
        <section id="upload"></section>
      </div>
      <div>
        <section id="pace"></section>
        <section id="activity"></section>
        <section id="access"></section>
      </div>
    </main>`;
  bindTopbar();
  tape = createTape(document.getElementById('tape'));
  renderTransport();
  renderNotice();
  renderScenes();
  renderMix();
  renderUpload();
  renderPace();
  renderActivity();
  renderAccess();
};

const renderTransport = () => {
  const { session, settings, voiceChannels, me } = state.data;
  const node = document.getElementById('transport');
  if (node === null) {
    return;
  }

  let title = 'Not playing';
  let detail = session.notice ?? 'Pick a voice channel and press play.';
  if (session.connected) {
    title = session.playing ? 'Playing' : 'Paused';
    const people =
      session.listeners === 1
        ? '1 person listening'
        : `${session.listeners} people listening`;
    detail = `in ${session.channelName ?? 'a voice channel'}, ${people}`;
  }

  const current = session.channelId ?? me.voiceChannelId ?? '';
  const options = voiceChannels
    .map((channel) => {
      const note = channel.joinable
        ? channel.listeners > 0
          ? ` (${channel.listeners})`
          : ''
        : ' (no access)';
      return `<option value="${esc(channel.id)}"${channel.id === current ? ' selected' : ''}${channel.joinable ? '' : ' disabled'}>${esc(channel.name)}${note}</option>`;
    })
    .join('');

  const disabled = me.canControl ? '' : ' disabled';
  node.innerHTML = `
    <button class="play-btn" id="toggle" type="button"${disabled}
      aria-label="${session.playing ? 'Pause the soundscape' : 'Play the soundscape'}">
      ${session.playing ? ICONS.pause : ICONS.play}
    </button>
    <div class="status">
      <h1>${title}</h1>
      <p>${esc(detail)}</p>
    </div>
    <div class="stage-controls">
      <div class="field">
        <label for="channel">Voice channel</label>
        <select id="channel"${disabled}>
          ${current === '' ? '<option value="" selected disabled>Choose a channel</option>' : ''}
          ${options}
        </select>
      </div>
      <div class="field">
        <label for="master">Volume <span class="volume-readout" id="master-readout">${Math.round(settings.volume * 100)}%</span></label>
        <input id="master" type="range" min="0" max="1" step="0.01" value="${settings.volume}"${disabled} />
      </div>
      ${session.connected ? `<button class="btn" id="leave" type="button"${disabled}>Leave channel</button>` : ''}
    </div>`;

  const channel = node.querySelector('#channel');
  node.querySelector('#toggle').addEventListener('click', () =>
    attempt(() =>
      session.playing
        ? guildApi('/pause', { method: 'POST' })
        : guildApi('/play', {
            method: 'POST',
            body: {
              channelId: session.connected
                ? undefined
                : channel.value || undefined,
            },
          }),
    ),
  );
  channel.addEventListener('change', () => {
    if (state.data.session.connected) {
      attempt(() =>
        guildApi('/connect', {
          method: 'POST',
          body: { channelId: channel.value },
        }),
      );
    }
  });
  node
    .querySelector('#leave')
    ?.addEventListener('click', () =>
      attempt(() => guildApi('/leave', { method: 'POST' })),
    );

  const master = node.querySelector('#master');
  const send = throttle((volume) => {
    attempt(() => guildApi('/volume', { method: 'PUT', body: { volume } }));
  }, 120);
  master.addEventListener('input', () => {
    document.getElementById('master-readout').textContent =
      `${Math.round(master.value * 100)}%`;
    send(Number(master.value));
  });
};

const renderNotice = () => {
  const node = document.getElementById('notice');
  if (node === null) {
    return;
  }

  const { me, settings } = state.data;
  if (!me.canControl) {
    node.innerHTML =
      '<p class="notice">You can watch, but only the DJ role and admins can change things on this server.</p>';
  } else if (!me.canManageSounds && settings.uploadMode === 'admins') {
    node.innerHTML = '';
  } else {
    node.innerHTML = '';
  }
};

const renderScenes = () => {
  const node = document.getElementById('scenes');
  if (node === null) {
    return;
  }

  const { scenes, settings, me } = state.data;
  const disabled = me.canControl ? '' : ' disabled';
  const active = scenes.find((scene) => scene.id === settings.sceneId);
  const summary =
    active === undefined
      ? 'A custom mix, not saved as a scene.'
      : settings.sceneDirty
        ? `${esc(active.name)}, with changes you have not saved.`
        : `Now using ${esc(active.name)}.`;

  node.innerHTML = `
    <header><h2>Scenes</h2><p>${summary}</p></header>
    <div class="scenes">
      ${scenes
        .map((scene) => {
          const parts = [];
          if (scene.beds > 0) {
            parts.push(`${scene.beds} bed${scene.beds === 1 ? '' : 's'}`);
          }
          parts.push(`${scene.sounds} sound${scene.sounds === 1 ? '' : 's'}`);
          return `
            <div class="scene-wrap">
              <button class="scene" type="button" data-scene="${esc(scene.id)}"
                aria-pressed="${scene.id === settings.sceneId}"${disabled}>
                <span class="scene-name">${esc(scene.emoji)} ${esc(scene.name)}</span>
                <span class="scene-meta">${esc(scene.description)}</span>
                <span class="scene-meta">${parts.join(', ')}</span>
              </button>
              ${
                scene.builtIn || !me.canControl
                  ? ''
                  : `<button class="icon-btn scene-delete" type="button" data-delete-scene="${esc(scene.id)}" aria-label="Delete the scene ${esc(scene.name)}">${ICONS.trash}</button>`
              }
            </div>`;
        })
        .join('')}
    </div>
    ${
      me.canControl
        ? `<form class="save-scene" id="save-scene">
             <label class="visually-hidden" for="scene-name">Name for the new scene</label>
             <input id="scene-name" type="text" maxlength="32" placeholder="Name this mix" required />
             <button class="btn" type="submit">Save current mix as a scene</button>
           </form>`
        : ''
    }`;

  node.querySelectorAll('[data-scene]').forEach((button) => {
    button.addEventListener('click', () =>
      attempt(() =>
        guildApi(`/scenes/${encodeURIComponent(button.dataset.scene)}/apply`, {
          method: 'POST',
        }),
      ),
    );
  });
  node.querySelectorAll('[data-delete-scene]').forEach((button) => {
    button.addEventListener('click', () => {
      if (
        confirm('Delete this scene? The sounds themselves stay in the library.')
      ) {
        attempt(() =>
          guildApi(
            `/scenes/${encodeURIComponent(button.dataset.deleteScene)}`,
            { method: 'DELETE' },
          ),
        );
      }
    });
  });
  node
    .querySelector('#save-scene')
    ?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = node.querySelector('#scene-name');
      const name = input.value.trim();
      if (
        await attempt(() =>
          guildApi('/scenes', { method: 'POST', body: { name } }),
        )
      ) {
        toast(`Saved the scene ${name}.`);
      }
    });
};

const soundRow = (sound) => {
  const { me } = state.data;
  const bed = sound.kind === 'loop';
  const disabled = me.canControl ? '' : ' disabled';
  const known = FREQUENCIES.some(([value]) => value === sound.mix.weight);
  const frequency = bed
    ? '<span></span>'
    : `<span class="row-frequency">
         <label class="visually-hidden" for="w-${esc(sound.key)}">How often ${esc(sound.name)} plays</label>
         <select id="w-${esc(sound.key)}" data-weight${disabled}>
           ${FREQUENCIES.map(([value, label]) => `<option value="${value}"${value === sound.mix.weight ? ' selected' : ''}>${label}</option>`).join('')}
           ${known ? '' : `<option value="${sound.mix.weight}" selected>×${sound.mix.weight}</option>`}
         </select>
       </span>`;
  const plays = sound.plays > 0 ? `, played ${sound.plays}×` : '';

  return `
    <div class="row${bed ? ' bed' : ''}${sound.mix.enabled ? '' : ' off'}" data-key="${esc(sound.key)}">
      <button class="switch" type="button" role="switch" aria-checked="${sound.mix.enabled}"
        aria-label="${esc(sound.name)} in the mix" data-toggle${disabled}></button>
      <div class="row-title">
        <div class="row-name">${esc(sound.name)}</div>
        <div class="row-sub">${formatDuration(sound.durationMs)}${bed ? ' loop' : ''}${plays}</div>
      </div>
      <div class="row-volume">
        <input type="range" min="0" max="2" step="0.05" value="${sound.mix.volume}"
          aria-label="Volume of ${esc(sound.name)}" data-volume${disabled} />
        <span data-volume-readout>${Math.round(sound.mix.volume * 100)}</span>
      </div>
      ${frequency}
      <div class="row-actions">
        <button class="icon-btn" type="button" data-preview aria-label="Preview ${esc(sound.name)} in this browser" title="Preview here">${ICONS.ear}</button>
        ${
          bed
            ? ''
            : `<button class="icon-btn" type="button" data-fire aria-label="Play ${esc(sound.name)} in the voice channel now" title="Play in voice now"${disabled}>${ICONS.fire}</button>`
        }
        ${
          sound.builtIn || !me.canManageSounds
            ? ''
            : `<button class="icon-btn" type="button" data-rename aria-label="Rename ${esc(sound.name)}" title="Rename">${ICONS.pencil}</button>
               <button class="icon-btn" type="button" data-remove aria-label="Delete ${esc(sound.name)}" title="Delete">${ICONS.trash}</button>`
        }
      </div>
    </div>`;
};

const groupRows = (sounds) => {
  const groups = new Map();
  for (const sound of sounds) {
    const label = sound.builtIn
      ? `Starter pack: ${sound.category}`
      : sound.category;
    groups.set(label, [...(groups.get(label) ?? []), sound]);
  }

  // Uploads first: they are what the server chose to add.
  const ordered = [...groups.entries()].sort(([, left], [, right]) => {
    return Number(left[0].builtIn) - Number(right[0].builtIn);
  });
  return ordered
    .map(
      ([label, group]) =>
        `<div class="group-label">${esc(label)}</div>${group.map(soundRow).join('')}`,
    )
    .join('');
};

const renderMix = () => {
  const bedsNode = document.getElementById('beds');
  const soundsNode = document.getElementById('sounds');
  if (bedsNode === null || soundsNode === null) {
    return;
  }

  const { sounds } = state.data;
  const beds = sounds.filter((sound) => sound.kind === 'loop');
  const needle = state.filter.toLowerCase();
  const oneShots = sounds.filter(
    (sound) =>
      sound.kind === 'oneshot' &&
      (needle === '' ||
        sound.name.toLowerCase().includes(needle) ||
        sound.category.toLowerCase().includes(needle)),
  );
  const bedsOn = beds.filter((sound) => sound.mix.enabled).length;
  const allOneShots = sounds.filter((sound) => sound.kind === 'oneshot');
  const soundsOn = allOneShots.filter((sound) => sound.mix.enabled).length;

  bedsNode.innerHTML = `
    <header>
      <h2><span class="swatch bed-swatch"></span>Beds</h2>
      <p>Loop continuously under everything. ${bedsOn} of ${beds.length} on.</p>
    </header>
    <div class="rows">${beds.map(soundRow).join('') || '<p class="empty">No beds yet. Upload a loop below.</p>'}</div>`;

  const hadFocus = document.activeElement?.id === 'filter';
  soundsNode.innerHTML = `
    <header>
      <h2><span class="swatch"></span>Sounds</h2>
      <p>Play one at a time, at the pace you set. ${soundsOn} of ${allOneShots.length} on.</p>
    </header>
    <div class="mix-tools">
      <label class="visually-hidden" for="filter">Filter sounds</label>
      <input id="filter" type="search" placeholder="Filter sounds" value="${esc(state.filter)}" />
    </div>
    <div class="rows">${
      groupRows(oneShots) ||
      `<p class="empty">${needle === '' ? 'No sounds yet. Upload some below.' : 'Nothing matches that filter.'}</p>`
    }</div>`;

  const filter = soundsNode.querySelector('#filter');
  filter.addEventListener('input', () => {
    state.filter = filter.value;
    renderMix();
  });
  if (hadFocus) {
    filter.focus();
    filter.setSelectionRange(filter.value.length, filter.value.length);
  }

  for (const row of document.querySelectorAll('.row[data-key]')) {
    bindRow(row);
  }
};

const bindRow = (row) => {
  const key = row.dataset.key;
  const find = () => state.data.sounds.find((sound) => sound.key === key);
  const patch = (body) =>
    attempt(() =>
      guildApi(`/sounds/${encodeURIComponent(key)}`, { method: 'PATCH', body }),
    );

  row.querySelector('[data-toggle]').addEventListener('click', () => {
    patch({ enabled: !find().mix.enabled });
  });

  const volume = row.querySelector('[data-volume]');
  const sendVolume = throttle((value) => patch({ volume: value }), 150);
  volume.addEventListener('input', () => {
    row.querySelector('[data-volume-readout]').textContent = Math.round(
      volume.value * 100,
    );
    sendVolume(Number(volume.value));
  });

  row.querySelector('[data-weight]')?.addEventListener('change', (event) => {
    patch({ weight: Number(event.target.value) });
  });

  row.querySelector('[data-preview]').addEventListener('click', () => {
    preview?.pause();
    preview = new Audio(
      `/api/guilds/${state.guildId}/sounds/${encodeURIComponent(key)}/audio`,
    );
    preview.volume = Math.min(
      1,
      find().mix.volume * state.data.settings.volume * 1.5,
    );
    preview
      .play()
      .catch(() => toast('This browser could not play that sound.', 'error'));
    if (find().kind === 'loop') {
      setTimeout(() => preview?.pause(), 8000);
    }
  });

  row
    .querySelector('[data-fire]')
    ?.addEventListener('click', () =>
      attempt(() =>
        guildApi(`/sounds/${encodeURIComponent(key)}/fire`, { method: 'POST' }),
      ),
    );

  row.querySelector('[data-rename]')?.addEventListener('click', () => {
    const name = prompt('New name for this sound', find().name);
    if (name !== null && name.trim() !== '') {
      patch({ name });
    }
  });

  row.querySelector('[data-remove]')?.addEventListener('click', () => {
    if (confirm(`Delete ${find().name}? This removes it from every scene.`)) {
      attempt(() =>
        guildApi(`/sounds/${encodeURIComponent(key)}`, { method: 'DELETE' }),
      );
    }
  });
};

/** Update one row in place (toggle, slider, select) without rebuilding the list. */
const patchRow = (sound) => {
  const row = document.querySelector(
    `.row[data-key="${CSS.escape(sound.key)}"]`,
  );
  if (row === null) {
    return;
  }

  row.classList.toggle('off', !sound.mix.enabled);
  row
    .querySelector('[data-toggle]')
    .setAttribute('aria-checked', String(sound.mix.enabled));
  const volume = row.querySelector('[data-volume]');
  if (document.activeElement !== volume) {
    volume.value = sound.mix.volume;
    row.querySelector('[data-volume-readout]').textContent = Math.round(
      sound.mix.volume * 100,
    );
  }
  const weight = row.querySelector('[data-weight]');
  if (weight !== null && document.activeElement !== weight) {
    weight.value = String(sound.mix.weight);
  }
};

const renderUpload = () => {
  const node = document.getElementById('upload');
  if (node === null) {
    return;
  }

  const { me, usage, limits, settings } = state.data;
  if (!me.canManageSounds) {
    node.innerHTML =
      settings.uploadMode === 'admins' && me.canControl
        ? '<p class="muted small">Only admins can add sounds on this server. An admin can change that under Access.</p>'
        : '';
    return;
  }

  const megabytes = (bytes) =>
    `${(bytes / 1024 / 1024).toFixed(bytes < 1024 * 1024 * 10 ? 1 : 0)} MB`;
  node.innerHTML = `
    <header>
      <h2>Add your own</h2>
      <p>${usage.count} of ${limits.maxSoundsPerGuild} uploads, ${megabytes(usage.bytes)} of ${megabytes(limits.maxGuildStorageBytes)} used.</p>
    </header>
    <div class="upload" id="dropzone">
      <div class="upload-options">
        <fieldset>
          <legend>Add files as</legend>
          <label class="choice"><input type="radio" name="kind" value="oneshot"${state.uploadKind === 'oneshot' ? ' checked' : ''} /> Sounds (up to ${limits.maxOneShotSeconds}s)</label>
          <label class="choice"><input type="radio" name="kind" value="loop"${state.uploadKind === 'loop' ? ' checked' : ''} /> Beds that loop (up to ${Math.round(limits.maxLoopSeconds / 60)} min)</label>
        </fieldset>
        <div class="field">
          <label for="upload-category">Category</label>
          <input id="upload-category" type="text" maxlength="24" placeholder="uploads" />
        </div>
        <div>
          <input class="visually-hidden" id="upload-files" type="file" multiple accept="audio/*,.mp3,.wav,.ogg,.opus,.flac,.m4a,.webm,.aac" />
          <label class="btn btn-primary" for="upload-files">Choose audio files</label>
        </div>
      </div>
      <p class="muted small">Or drop files anywhere in this box. MP3, WAV, OGG, FLAC, M4A or WebM, up to ${megabytes(limits.maxUploadBytes)} each.</p>
      <ul class="upload-list" id="upload-list">${state.uploads.map((item) => `<li class="${item.status === 'failed' ? 'failed' : ''}">${esc(item.name)}: ${esc(item.note)}</li>`).join('')}</ul>
    </div>`;

  node.querySelectorAll('input[name="kind"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      state.uploadKind = radio.value;
    });
  });

  const zone = node.querySelector('#dropzone');
  const input = node.querySelector('#upload-files');
  input.addEventListener('change', () => {
    uploadFiles([...input.files]);
    input.value = '';
  });
  zone.addEventListener('dragover', (event) => {
    event.preventDefault();
    zone.classList.add('dragging');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragging'));
  zone.addEventListener('drop', (event) => {
    event.preventDefault();
    zone.classList.remove('dragging');
    uploadFiles([...event.dataTransfer.files]);
  });
};

const uploadFiles = async (files) => {
  const category =
    document.getElementById('upload-category')?.value.trim() ?? '';
  const kind = state.uploadKind;
  const showProgress = () => {
    const list = document.getElementById('upload-list');
    if (list !== null) {
      list.innerHTML = state.uploads
        .map(
          (item) =>
            `<li class="${item.status === 'failed' ? 'failed' : ''}">${esc(item.name)}: ${esc(item.note)}</li>`,
        )
        .join('');
    }
  };

  const batch = files.map((file) => ({
    file,
    name: file.name,
    status: 'waiting',
    note: 'waiting',
  }));
  state.uploads = [...batch, ...state.uploads].slice(0, 12);
  showProgress();

  for (const item of batch) {
    item.note = 'uploading…';
    showProgress();
    const query = new URLSearchParams({ name: item.file.name, kind });
    if (category !== '') {
      query.set('category', category);
    }

    try {
      const added = await guildApi(`/sounds?${query.toString()}`, {
        method: 'POST',
        body: item.file,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
      item.status = 'done';
      item.note = `added as ${added.name}`;
    } catch (error) {
      item.status = 'failed';
      item.note = error.message;
    }
    showProgress();
  }
};

const renderPace = () => {
  const node = document.getElementById('pace');
  if (node === null) {
    return;
  }

  const { pace, me } = state.data;
  const disabled = me.canControl ? '' : ' disabled';
  node.innerHTML = `
    <header><h2>Pace</h2><p id="pace-summary">${esc(pace.summary)}</p></header>
    <div class="segmented" role="group" aria-label="Pace presets">
      ${pace.presets
        .map(
          (preset) =>
            `<button type="button" data-preset="${esc(preset.name)}" aria-pressed="${preset.name === pace.preset}" title="${esc(preset.description)}"${disabled}>${esc(preset.label)}</button>`,
        )
        .join('')}
      ${pace.preset === 'custom' ? '<button type="button" aria-pressed="true" disabled>Custom</button>' : ''}
    </div>
    <div class="curve"><canvas id="curve" role="img" aria-label="Pace curve: how likely each length of silence is"></canvas></div>
    <p class="muted small">
      Left is short gaps, right is long ones. Taller means more likely.
      ${me.canControl ? 'Drag a point to reshape it, double-click to add one, right-click to remove one.' : ''}
    </p>`;

  node.querySelectorAll('[data-preset]').forEach((button) => {
    button.addEventListener('click', () =>
      attempt(() =>
        guildApi('/pace', {
          method: 'PUT',
          body: { preset: button.dataset.preset },
        }),
      ),
    );
  });

  curve = createCurveEditor(document.getElementById('curve'), {
    points: pace.points,
    editable: me.canControl,
    onChange: (points) => {
      attempt(() => guildApi('/pace', { method: 'PUT', body: { points } }));
    },
  });
};

const renderActivity = () => {
  const node = document.getElementById('activity');
  if (node === null) {
    return;
  }

  const { recent } = state.data.session;
  node.innerHTML = `
    <header><h2>Just played</h2></header>
    ${
      recent.length === 0
        ? '<p class="empty">Nothing yet. Sounds show up here as they play.</p>'
        : `<ul class="activity">${recent
            .slice(0, 8)
            .map(
              (event) =>
                `<li><span>${esc(event.name)}${event.source === 'manual' && event.by ? ` <span class="muted">fired by ${esc(event.by)}</span>` : ''}</span><time data-at="${event.at}">${formatAgo(event.at)}</time></li>`,
            )
            .join('')}</ul>`
    }`;
};

const renderAccess = () => {
  const node = document.getElementById('access');
  if (node === null) {
    return;
  }

  const { me, settings, roles, limits } = state.data;
  if (!me.isAdmin) {
    node.innerHTML = '';
    return;
  }

  node.innerHTML = `
    <header><h2>Access</h2><p>Only admins see this.</p></header>
    <div class="access">
      <fieldset>
        <legend>Who can control the soundscape</legend>
        <label class="choice"><input type="radio" name="control" value="everyone"${settings.controlMode === 'everyone' ? ' checked' : ''} /> Everyone on the server</label>
        <label class="choice"><input type="radio" name="control" value="dj"${settings.controlMode === 'dj' ? ' checked' : ''} /> Only this role, and admins</label>
        <label class="visually-hidden" for="dj-role">DJ role</label>
        <select id="dj-role">
          <option value="">No DJ role chosen</option>
          ${roles.map((role) => `<option value="${esc(role.id)}"${role.id === settings.djRoleId ? ' selected' : ''}>${esc(role.name)}</option>`).join('')}
        </select>
      </fieldset>
      <fieldset>
        <legend>Who can add and delete sounds</legend>
        <label class="choice"><input type="radio" name="upload" value="admins"${settings.uploadMode === 'admins' ? ' checked' : ''} /> Admins only</label>
        <label class="choice"><input type="radio" name="upload" value="controllers"${settings.uploadMode === 'controllers' ? ' checked' : ''} /> Anyone who can control</label>
      </fieldset>
      <fieldset>
        <legend>When the channel empties</legend>
        <label class="choice"><input type="checkbox" id="stay"${settings.stayWhenEmpty ? ' checked' : ''} /> Stay anyway. Otherwise it leaves after ${limits.aloneTimeoutMinutes} minutes alone.</label>
      </fieldset>
    </div>`;

  const save = async (body) => {
    if (
      !(await attempt(() => guildApi('/access', { method: 'PATCH', body })))
    ) {
      renderAccess();
    }
  };
  node.querySelectorAll('input[name="control"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      const djRoleId = node.querySelector('#dj-role').value || null;
      save({ controlMode: radio.value, djRoleId });
    });
  });
  node.querySelector('#dj-role').addEventListener('change', (event) => {
    const djRoleId = event.target.value || null;
    save(
      djRoleId === null ? { djRoleId, controlMode: 'everyone' } : { djRoleId },
    );
  });
  node.querySelectorAll('input[name="upload"]').forEach((radio) => {
    radio.addEventListener('change', () => save({ uploadMode: radio.value }));
  });
  node.querySelector('#stay').addEventListener('change', (event) => {
    save({ stayWhenEmpty: event.target.checked });
  });
};

// -------------------------------------------------------------- live state

const tick = () => {
  if (state.data === null || tape === null) {
    return;
  }

  const { session, sounds } = state.data;
  const bedsOn = session.playing
    ? sounds.filter((sound) => sound.kind === 'loop' && sound.mix.enabled)
    : [];
  tape.draw({ session, beds: bedsOn.length });

  const legend = document.getElementById('tape-legend');
  if (legend !== null) {
    let next = 'Nothing scheduled';
    if (session.nowPlaying.length > 0) {
      next = `Playing now: <strong>${esc(session.nowPlaying.map((event) => event.name).join(', '))}</strong>`;
    } else if (session.playing && session.nextAt !== null) {
      next = `Next sound in <strong>${formatClock(session.nextAt - Date.now())}</strong>`;
    } else if (session.playing) {
      next =
        bedsOn.length > 0
          ? 'Beds only. No sounds are switched on.'
          : 'Nothing scheduled';
    }
    const beds =
      bedsOn.length > 0
        ? `Beds: ${esc(bedsOn.map((sound) => sound.name).join(', '))}`
        : '10 minutes ago';
    const html = `<span>${beds}</span><span>${next}</span>`;
    if (legend.innerHTML !== html) {
      legend.innerHTML = html;
    }
  }

  document.querySelectorAll('time[data-at]').forEach((node) => {
    const text = formatAgo(Number(node.dataset.at));
    if (node.textContent !== text) {
      node.textContent = text;
    }
  });
};

const connectEvents = () => {
  state.events?.close();
  const events = new EventSource(`/api/guilds/${state.guildId}/events`);
  state.events = events;

  events.addEventListener('session', (event) => {
    state.data.session = JSON.parse(event.data);
    whenIdle(renderTransport);
    renderActivity();
  });
  events.addEventListener('settings', (event) => {
    const update = JSON.parse(event.data);
    state.data.settings = update.settings;
    state.data.scenes = update.scenes;
    const paceChanged =
      JSON.stringify(update.pace.points) !==
      JSON.stringify(state.data.pace.points);
    state.data.pace = update.pace;
    whenIdle(renderTransport);
    renderScenes();
    if (paceChanged || curve === null) {
      whenIdle(renderPace);
    } else {
      const summary = document.getElementById('pace-summary');
      if (summary !== null) {
        summary.textContent = update.pace.summary;
      }
    }
    if (document.activeElement?.closest('#access') === null) {
      renderAccess();
    }
  });
  events.addEventListener('sounds', async (event) => {
    state.data.sounds = JSON.parse(event.data);
    whenIdle(renderMix);
    // Usage and scene counts ride along with the full state.
    const fresh = await guildApi('/state').catch(() => null);
    if (fresh !== null) {
      state.data.usage = fresh.usage;
      state.data.scenes = fresh.scenes;
      const header = document.querySelector('#upload header p');
      if (header !== null) {
        const megabytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
        header.textContent = `${fresh.usage.count} of ${fresh.limits.maxSoundsPerGuild} uploads, ${megabytes(fresh.usage.bytes)} of ${megabytes(fresh.limits.maxGuildStorageBytes)} used.`;
      }
      renderScenes();
    }
  });
  events.addEventListener('sound', (event) => {
    for (const sound of JSON.parse(event.data)) {
      const index = state.data.sounds.findIndex(
        (entry) => entry.key === sound.key,
      );
      if (index !== -1) {
        state.data.sounds[index] = sound;
        patchRow(sound);
      }
    }
  });
  events.addEventListener('played', (event) => {
    const played = JSON.parse(event.data);
    const sound = state.data.sounds.find((entry) => entry.key === played.key);
    if (sound !== undefined) {
      sound.plays += 1;
    }
  });
};

// -------------------------------------------------------------------- boot

const boot = async () => {
  try {
    state.me = await api('/me');
  } catch (error) {
    app.innerHTML = `<p class="boot">${esc(error.message)}</p>`;
    return;
  }

  const match = /^\/g\/([^/]+)$/.exec(location.pathname);
  if (state.me.user === null) {
    renderLanding();
    return;
  }

  if (match === null) {
    const installed = (state.me.servers ?? []).filter(
      (server) => server.installed,
    );
    if (installed.length === 1 && state.me.demo) {
      location.replace(`/g/${installed[0].id}`);
      return;
    }
    renderPicker();
    return;
  }

  state.guildId = decodeURIComponent(match[1]);
  try {
    state.data = await guildApi('/state');
  } catch (error) {
    app.innerHTML = `${topbar()}<main class="picker"><h1>${esc(error.message)}</h1><p><a href="/">Choose another server</a></p></main>`;
    bindTopbar();
    return;
  }

  document.title = `${state.data.guild.name} · Soundscape`;
  renderRoom();
  connectEvents();
  setInterval(tick, 250);
  tick();
};

boot();
