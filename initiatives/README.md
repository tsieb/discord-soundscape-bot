# Initiatives

Planning documents, kept as written. Initiatives 1–15 describe version 1 (a
single-machine bot with a localhost dashboard). Version 2 rebuilt the bot as a
hosted, multi-server service; this table says where each idea ended up.

| # | Initiative | Status in version 2 |
|---|---|---|
| 1–5 | Bootstrap, audio engine, scheduler, commands, polish | Rebuilt. See `docs/ARCHITECTURE.md`. |
| 6 | Scenes | Shipped: seven built-in scenes, plus save/delete your own. A scene is the whole mix (sounds on, volumes, frequency, pace, master volume). |
| 7 | Smart scheduling | Partly: leaves empty channels, resumes after restarts, optional stay-when-empty. Weekly timed auto-join is not built. |
| 8 | Event triggers | Not built. Keyword triggers need the privileged message-content intent, which a public bot should not ask for. |
| 9 | Layered audio | Shipped: a real PCM mixer. Looping beds, timeline sounds and soundboard hits overlap. |
| 10 | Access control | Shipped, simplified: admins, an optional DJ role, and a setting for who may upload. |
| 11 | Soundboard | Shipped: `/soundboard`, a button on the panel, and fire buttons in the control room. |
| 12 | Statistics | Partly: play counts and last-played per sound. No leaderboards or history export. |
| 13 | Per-sound configuration | Shipped, simplified: on/off, volume and frequency per sound. Per-sound interval overrides were dropped in favour of one timeline with weighted picks. |
| 14 | Density curves | Shipped as "pace": presets plus the curve editor. |
| 15 | Local dashboard | Replaced by the hosted control room with Discord login. |
