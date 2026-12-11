# Architecture

Soundscape is one Node process that is both a Discord bot and a web server.
Everything a person can do goes through a single class, `SoundscapeService`,
so slash commands, panel buttons and the web control room cannot drift apart.

```
 Discord gateway                         Browser
      │                                     │
┌─────▼────────────────┐        ┌───────────▼───────────────┐
│ src/discord          │        │ src/web                   │
│  commands/  render   │        │  auth (Discord OAuth)     │
│  interactions        │        │  server (REST + SSE)      │
│  panel-manager       │        │  public/ (control room)   │
└─────┬────────────────┘        └───────────┬───────────────┘
      │        same calls, same Actor        │
      └────────────────┬─────────────────────┘
               ┌───────▼────────────────┐
               │ core/SoundscapeService │  permissions, scenes, mix,
               │   emits `change`       │  transport, lifecycle
               └───┬───────────┬────────┘
                   │           │
      ┌────────────▼──┐   ┌────▼──────────────┐
      │ GuildSession  │   │ store/ (SQLite)   │
      │ timeline+beds │   │ library/ (sounds) │
      └──────┬────────┘   └───────────────────┘
      ┌──────▼────────┐
      │ audio/Mixer   │◄─ audio/decoder (FFmpeg → PCM)
      └──────┬────────┘
      ┌──────▼────────┐
      │ audio/voice   │──► Discord voice
      └───────────────┘
```

## Directory map

| Path | What lives there |
|---|---|
| `src/index.ts` | Composition root. Builds everything, wires shutdown. |
| `src/config.ts` | Environment → typed `AppConfig`. The only place `process.env` is read. |
| `src/types.ts` | Shared data shapes. |
| `src/domain/` | Pure rules: pace curves, permission levels. No I/O. |
| `src/core/` | `SoundscapeService`, `GuildSession`, the `DiscordDirectory` interface, demo directory. |
| `src/audio/` | PCM mixer, FFmpeg decoder, upload conversion, voice connections. |
| `src/library/` | Starter pack definition, built-in scenes, per-server sound library. |
| `src/store/` | SQLite schema and queries. |
| `src/discord/` | Client wiring, commands, message rendering, the self-updating panel. |
| `src/web/` | Express server, OAuth sessions, live event stream, static control room. |
| `scripts/` | Starter-pack renderer, version 1 importer, build helper. |
| `deploy/` | CloudFormation template. |

## Decisions worth knowing

### One control surface

`SoundscapeService` takes an `Actor` (user, display name, access level) on
every mutating call and checks it there. The Discord and web layers only
translate: they build an `Actor`, call a method, and render the result. User
mistakes are thrown as errors whose message is written for the person
(`ControlError`, `PermissionError`, `LibraryError`, `MediaError`,
`VoiceJoinError`); `isUserError` tells the edges which messages are safe to
show.

After every change the service emits `change` with a scope (`session`,
`settings`, `sounds`, `sound`, `scenes`, `played`). The panel manager and the
web event stream both listen to it, which is how a slider moved in a browser
updates the panel in Discord and every other open tab.

### One timeline, weighted picks

Each server has a single timeline. After a sound finishes, the next gap is
drawn from the server's pace curve (`domain/pace.ts`, inverse-CDF sampling of
a piecewise-linear density). When the gap is over, one enabled one-shot is
picked at random, weighted by its frequency, never the same one twice running.
Adding sounds therefore changes *what* plays, not *how often*.

Version 1 ran one independent timer per sound, so a bigger library meant a
busier channel and overlapping sounds were dropped.

### A real mixer

`audio/mixer.ts` sums any number of 48 kHz stereo PCM voices in 20 ms frames,
with per-voice gain ramps (fades) and a smoothed master gain. That is what
lets beds loop under timeline sounds, soundboard hits overlap, and volume
changes take effect mid-sound. The mixer only opens an output stream while
something is sounding, so the bot is silent (and not shown as speaking)
between sounds. Voices are fed by FFmpeg child processes with backpressure.

### Per-server everything

Built-in sounds (`b:<slug>` keys) are shared and read-only. Uploads
(`g:<id>` keys) belong to one server and live in `DATA_DIR/sounds/<server>/`.
The mix (on/off, volume, frequency per sound), scenes, settings, play counts
and the panel reference are all keyed by server in SQLite. Uploads are
validated with ffprobe against a container allowlist and re-encoded to
Ogg/Opus before they are kept, so nothing a stranger uploaded is ever handed
to the decoder as-is.

### Discord behind an interface

The core never imports discord.js. It sees `DiscordDirectory` (servers,
members, channels, roles) and `VoiceGateway` (join, play a stream). Real
implementations read the gateway cache; `DemoDirectory` and `NullVoiceGateway`
stand in for tests and `npm run demo`.

Member roles are fetched over REST with a 30-second cache, because role
updates are only pushed to bots holding a privileged intent, and this bot asks
for none (`Guilds` and `GuildVoiceStates` only).

### Unattended operation

- Open voice sessions are written to SQLite. On start the bot rejoins the
  ones that still have listeners (or are set to stay) and resumes playback.
- When the last person leaves, a timer starts; the bot leaves after
  `ALONE_TIMEOUT_MINUTES` unless the server chose "stay".
- Slash commands are registered on every start, so a deploy is the whole
  release process.

### On-demand hosting

With `INTERNAL_SECRET` set, interactions arrive over HTTP from the wake Lambda
(`deploy/aws/wake/`) rather than the gateway. `Bot.ingestInteraction` feeds
them into discord.js, which builds the usual interaction objects, so the
commands do not know the difference. Interactions that arrived while the
instance was booting were already answered with "thinking…" by the Lambda;
`adoptDeferred` makes their first reply edit that response. `/internal/idle`
reports whether anything is in use, which the host's shutdown timer polls.

### Web security

- Login is Discord OAuth (`identify guilds`). The session cookie is HttpOnly,
  SameSite=Lax, Secure on HTTPS; only its SHA-256 is stored.
- Access to a server's API is decided by asking Discord for that member, not
  by trusting the OAuth server list.
- State-changing requests must carry an `X-Soundscape` header and, if an
  `Origin` is present, match `PUBLIC_URL`. No CORS is granted.
- A strict Content-Security-Policy; fonts and scripts are self-hosted.

## Testing

`npm test` runs Vitest. The service and web suites run the real service,
store (in-memory SQLite), mixer and sessions against the demo directory, a
null voice link and a fake decoder. `tests/audio-integration.test.ts` runs
real FFmpeg through the mixer into the Opus encoder and is skipped where
FFmpeg is missing. Nothing in the suite talks to Discord.
