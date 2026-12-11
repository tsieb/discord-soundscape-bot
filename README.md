# Soundscape

A Discord bot that sits in a voice channel and fills it with sound: looping
background beds, plus single sounds that land when nobody expects them. It
comes with a web control room, so nobody needs to memorise commands and
nobody's PC has to stay on.

- **One command to start.** Join a voice channel, type `/play`.
- **One panel to run it.** `/soundscape` posts a message with play/pause,
  volume, scene and pace controls as buttons, and a soundboard.
- **A control room in the browser.** Log in with Discord, pick a server, and
  get sliders for every sound, a live timeline, drag-and-drop uploads and a
  pace curve you can draw.
- **Every server gets its own library, scenes and settings.** A built-in
  starter pack means it works the moment it is invited.
- **Runs unattended.** It leaves empty channels, rejoins after restarts, and
  keeps its state in one SQLite file.

## Using it in Discord

| Command | What it does |
|---|---|
| `/play [scene]` | Join your voice channel and start. Optionally switch scene first. |
| `/pause` | Stop the sound, stay in the channel. |
| `/leave` | Stop and leave. |
| `/soundscape` | Post the control panel. It stays up to date whoever changes things. |
| `/soundboard` | A private grid of buttons that fire sounds instantly. |
| `/volume percent` | Master volume. |
| `/pace preset` | How often sounds happen: Ambient, Bursty, Sparse, Heartbeat, Steady. |
| `/scene use · save · delete · list` | Scenes are saved mixes. Seven are built in. |
| `/sounds list · play · add · remove · tune` | Browse, fire, upload, delete, and set a sound's volume and frequency. |
| `/settings` | Admins: who can control, who can upload, whether to stay in empty channels. |
| `/help` | A short guide, with the link to the control room. |

### Who can do what

- **Admins** (Manage Server) can do everything, including `/settings`.
- **Controllers** can play, pause, mix, switch and save scenes. By default
  that is everyone; admins can limit it to a DJ role.
- **Uploading and deleting sounds** is admin-only by default; admins can open
  it to all controllers.

The same rules apply to slash commands, panel buttons and the control room.

### How it sounds

- **Beds** loop continuously while the soundscape plays (rain, wind, a drone).
- **Sounds** play one at a time on a single timeline. The **pace** decides how
  long the silences are; each sound's **frequency** decides how often it is
  the one picked.
- **Soundboard** hits play immediately, over everything else.

Uploads are converted to Ogg/Opus on arrival. Limits per server (all
configurable): 100 sounds, 10 MB per file, 150 MB in total, 60 s per sound,
10 min per bed.

## Running it

You need a Discord application: create one at
<https://discord.com/developers/applications>, add a bot, and note the bot
token, the application ID and the OAuth2 client secret. No privileged intents
are required. Under **OAuth2 → Redirects**, add `<your URL>/auth/callback`.

### Locally

Needs Node 24+ and FFmpeg.

```bash
npm install
npm run generate-sounds     # renders the starter pack with FFmpeg
cp .env.example .env        # fill in the three Discord values; set PUBLIC_URL=http://localhost:8080
npm run dev
```

Slash commands register themselves on start (set `GUILD_ID` to register to one
server instantly while developing).

No Discord application handy? `npm run demo` runs the control room against a
pretend server at <http://localhost:8080>, with real audio decoding and mixing
that plays to nobody.

### On a server, with Docker

Point a DNS name at the machine, then:

```bash
cp .env.example .env        # fill in the Discord values and PUBLIC_HOSTNAME
docker compose up -d --build
```

Caddy obtains the HTTPS certificate. Data lives in the `soundscape-data`
volume. See [docs/DEPLOYING.md](docs/DEPLOYING.md) for the on-demand AWS
setup (the server switches off when idle and wakes on the next command),
updates, backups and moving a version 1 library across.

## Development

```bash
npm test          # unit and integration tests (the FFmpeg ones skip without FFmpeg)
npm run lint
npm run typecheck
npm run build
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the pieces fit.
