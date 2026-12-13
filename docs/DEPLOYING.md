# Deploying

Soundscape is one container: the Discord bot and the web control room in a
single Node process, with FFmpeg alongside. It needs outbound internet (Discord
gateway and voice), inbound 80/443 for the control room, and a disk for
`/data`. It is not built to run as more than one copy: voice sessions live in
memory, and SQLite is a single-writer file.

## Before the first deploy: Discord developer portal

1. Create an application and add a bot. Copy the **bot token**, the
   **application ID** and the **OAuth2 client secret**.
2. Under **OAuth2 → Redirects**, add `https://<your hostname>/auth/callback`.
   Login fails with "invalid redirect" until this matches exactly.
3. Under **Installation**, keep "Guild Install" on. The bot's own "Add to a
   server" links ask for View Channels, Send Messages, Embed Links, Connect
   and Speak.
4. To let people other than you add it, turn on **Public Bot** on the Bot tab.

No privileged gateway intents are needed.

## Any Linux box with Docker

```bash
git clone https://github.com/tsieb/discord-soundscape-bot.git && cd discord-soundscape-bot
cp .env.example .env    # DISCORD_TOKEN, CLIENT_ID, CLIENT_SECRET, PUBLIC_HOSTNAME
docker compose up -d --build
```

`PUBLIC_HOSTNAME` must already resolve to the machine, or Caddy cannot get a
certificate. Update with `git pull && docker compose up -d --build`. Playback
resumes by itself: the bot remembers which channels it was in.

## AWS, on demand (CloudFormation)

`deploy/aws/soundscape.yml` runs the bot on one `t4g.small` instance that
switches itself off when nobody is using it, and a Lambda function that
switches it back on.

```
Discord ──commands, buttons──► API Gateway ─► wake Lambda ──► instance (bot + control room)
Browser ──https://<entry>────►      "            "      └─ starts it if it is off
Browser ──https://<room>─────────────────────────────────► instance, once it is up
```

- **Entry hostname** (for example `noisegoblin.click`) is always up. Discord
  sends every interaction there, and it is the link people open. If the
  instance is off, the Lambda starts it, tells Discord "thinking…" (or shows a
  "Waking up" page), and hands the interaction over when the bot is ready.
  A cold start takes about a minute; after that everything is instant.
- **Room hostname** (for example `room.noisegoblin.click`) is the instance
  itself. It has no fixed address; it updates its own DNS record on each boot.
- **Switching off:** a timer on the instance asks the app once a minute whether
  anything is happening. After `IdleMinutes` (default 10) with no voice
  session and no open control room, it shuts down. A server that turns on
  "stay when the channel empties" keeps the instance running.

Rough cost in `ca-central-1`: about 2 USD a month parked (16 GB disk, hosted
zone, snapshots) plus under 2 cents an hour while it is on. The Lambda and API
Gateway stay inside the free tier at this scale. `IdleMinutes=0` turns the
same stack into an always-on deployment at roughly 15 USD a month.

### Steps

All commands use an identity that may create IAM roles, for example
`export AWS_PROFILE=siebland-prod-admin AWS_REGION=ca-central-1`.

1. **Register the domain** (skip if you already have a hosted zone):

   ```bash
   deploy/aws/register-domain.sh noisegoblin.click
   ```

   It checks availability and price, copies the contact details from a domain
   already in the account, asks before paying, and prints the hosted zone id.

2. **Store the Discord credentials:**

   ```bash
   deploy/aws/setup-secrets.sh
   ```

   It asks for the bot token, application ID, public key and client secret,
   and generates the secret shared by the Lambda and the bot.

3. **Push the code** the instance should run, then **create the stack:**

   ```bash
   deploy/aws/deploy.sh <hosted-zone-id> noisegoblin.click room.noisegoblin.click
   ```

   Add `GitRef=<branch>` to run something other than `main`. The first boot
   builds the image (5 to 10 minutes); the instance then idles and switches
   itself off.

4. **Point Discord at it**, using the stack outputs:
   - General Information → **Interactions Endpoint URL** →
     `https://noisegoblin.click/discord/interactions`. Discord tests it when
     you save; the Lambda answers even with the instance off.
   - OAuth2 → Redirects → `https://room.noisegoblin.click/auth/callback`.

5. **Try it:** run `/start` in a voice channel. The first reply appears after
   the instance has started.

To roll out new commits, start the instance (open the entry URL), then run the
`UpdateCommand` output. There is no SSH; use Session Manager, and
`sudo tail -f /var/log/cloud-init-output.log` to watch the first boot.

Once an Interactions Endpoint URL is set, Discord stops sending interactions
over the gateway, so a local `npm run dev` with the same application will not
receive commands. Use a second Discord application for development.

## Backups

Everything worth keeping is in the data volume: `soundscape.db` (settings,
scenes, mixes, play counts, logins) and `sounds/<server id>/` (uploads). The
AWS template snapshots the whole disk weekly. Elsewhere, copy the volume while
the container is stopped, or use `sqlite3 soundscape.db ".backup copy.db"`
while it runs.

## Moving a version 1 library across

Version 1 kept one `sounds/` folder for every server. To give a server those
sounds, with their old per-sound volume, weight and on/off state:

1. Add the bot to the server and run any command there once.
2. Stop the bot, then run, with `DATA_DIR` pointing at the live data:

   ```bash
   npm run import-legacy -- --guild <server id> --sounds /path/to/old/sounds --data /path/to/old/data
   ```

   Subfolders become categories. Files are converted to Ogg/Opus and count
   toward the server's limits.

For a handful of files it is quicker to drag them into the control room.
