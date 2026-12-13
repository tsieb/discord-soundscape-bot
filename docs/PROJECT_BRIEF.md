# Discord Soundscape Bot - Project Brief

## Vision

A hosted Discord bot that joins voice channels and plays random sounds at
unpredictable intervals, recreating the experience of those YouTube videos where
unexpected sounds punctuate long stretches of silence. The result is an ambient,
surprising, sometimes hilarious soundscape for voice chat participants.

## Goals

- **Voice channel presence** - The bot joins a voice channel and plays looping
  beds and randomly timed one-off sounds.
- **Anyone can run it** - A hosted service that any server can invite. Every
  control is available to the people in that server, not just the host: slash
  commands, a button panel in Discord, and a web control room.
- **Per-server everything** - Each server has its own sound library, scenes,
  mix, pace and permissions, with a built-in starter pack so it works at once.
- **Unattended** - Runs in the cloud, survives restarts, leaves empty channels.
- **Small** - One process, one SQLite file, one container.

## Non-Goals

- Music playback, queuing, or streaming from YouTube/Spotify/etc.
- Recording, voice activity detection, or reading message content.
- Sharding or running more than one copy. If it ever needs that, the voice
  sessions and SQLite store are the parts to revisit.

## User Experience

1. An admin adds the bot from the control room or an invite link.
2. Someone joins a voice channel and types `/start`.
3. `/soundscape` posts a panel: play/pause, volume, scene, pace, soundboard,
   and a link to the control room.
4. In the control room they switch scenes, move sliders, upload sounds and
   draw the pace curve. Changes are heard immediately and show up for
   everyone else watching.
5. When everyone leaves, so does the bot.

## Success Criteria

- A stranger can add the bot to a server and have sound playing in under a
  minute without reading documentation.
- Nothing can only be done by the person hosting it.
- A deploy or crash is not noticed by listeners beyond a short gap.
- Adding sounds needs no code changes and no access to the host.
