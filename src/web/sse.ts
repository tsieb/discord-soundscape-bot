import { Response } from 'express';
import { Change, SoundscapeService } from '../core/soundscape-service';

const FLUSH_DELAY_MS = 80;
const KEEP_ALIVE_MS = 20_000;

/**
 * One browser's live view of one server. Changes are collected for a few
 * milliseconds and sent as whole slices, so a burst of events (a scene switch
 * touches dozens of sounds) becomes one small update instead of a flood.
 */
export class GuildStream {
  private readonly dirty = new Set<string>();

  private readonly soundKeys = new Set<string>();

  private timer: NodeJS.Timeout | null = null;

  private readonly keepAlive: NodeJS.Timeout;

  private readonly listener: (guildId: string, change: Change) => void;

  constructor(
    private readonly response: Response,
    private readonly service: SoundscapeService,
    private readonly guildId: string,
  ) {
    response.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    response.flushHeaders();
    this.send('session', service.getSessionSnapshot(guildId));

    this.listener = (changedGuildId, change) => {
      if (changedGuildId !== guildId) {
        return;
      }

      if (change.scope === 'played') {
        this.send('played', change.event);
        return;
      }

      if (change.scope === 'sound') {
        this.soundKeys.add(change.key);
      }

      this.dirty.add(change.scope);
      this.timer ??= setTimeout(() => {
        this.flush();
      }, FLUSH_DELAY_MS);
    };
    service.on('change', this.listener);

    this.keepAlive = setInterval(() => {
      response.write(': keep-alive\n\n');
    }, KEEP_ALIVE_MS);
    this.keepAlive.unref();

    response.on('close', () => {
      this.close();
    });
  }

  public close(): void {
    this.service.off('change', this.listener);
    clearInterval(this.keepAlive);
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (!this.response.writableEnded) {
      this.response.end();
    }
  }

  private flush(): void {
    this.timer = null;
    const { service, guildId } = this;

    if (this.dirty.has('session')) {
      this.send('session', service.getSessionSnapshot(guildId));
    }

    if (this.dirty.has('settings') || this.dirty.has('scenes')) {
      this.send('settings', {
        settings: service.getSettingsView(guildId),
        pace: service.getPaceView(guildId),
        scenes: service.listSceneViews(guildId),
      });
    }

    if (this.dirty.has('sounds')) {
      this.send('sounds', service.listSounds(guildId));
    } else if (this.soundKeys.size > 0) {
      const changed = service
        .listSounds(guildId)
        .filter((sound) => this.soundKeys.has(sound.key));
      this.send('sound', changed);
    }

    this.dirty.clear();
    this.soundKeys.clear();
  }

  private send(event: string, data: unknown): void {
    if (!this.response.writableEnded) {
      this.response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  }
}
