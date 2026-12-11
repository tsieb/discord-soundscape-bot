import { Client } from 'discord.js';
import { SoundscapeService } from '../core/soundscape-service';
import { PanelRef } from '../types';
import * as logger from '../util/logger';
import { RenderedMessage, renderPanel } from './render';

const UPDATE_DELAY_MS = 1200;

const fingerprint = (message: RenderedMessage): string => {
  return JSON.stringify({
    embeds: message.embeds.map((embed) => embed.toJSON()),
    components: message.components.map((component) => component.toJSON()),
  });
};

/**
 * Keeps each server's control panel message in step with reality, whoever
 * changed things and wherever they did it (a command, a button, the web).
 * Edits are debounced and skipped when nothing visible changed.
 */
export class PanelManager {
  private readonly pending = new Map<string, NodeJS.Timeout>();

  private readonly lastSent = new Map<string, string>();

  constructor(
    private readonly client: Client,
    private readonly service: SoundscapeService,
    private readonly publicUrl: string,
  ) {
    service.on('change', (guildId, change) => {
      if (change.scope === 'played' || change.scope === 'sound') {
        return;
      }

      this.schedule(guildId);
    });
  }

  /** Make a freshly posted message the server's one live panel. */
  public async adopt(guildId: string, panel: PanelRef): Promise<void> {
    const previous = this.service.getPanel(guildId);
    this.service.setPanel(guildId, panel);
    this.markFresh(guildId);

    if (previous !== null && previous.messageId !== panel.messageId) {
      try {
        const channel = this.client.channels.cache.get(previous.channelId);
        if (channel?.isTextBased() === true) {
          await channel.messages.delete(previous.messageId);
        }
      } catch {
        // The old panel was already gone, or we cannot see that channel.
      }
    }
  }

  /** Record that the panel was just re-rendered by an interaction reply. */
  public markFresh(guildId: string): void {
    this.lastSent.set(
      guildId,
      fingerprint(renderPanel(this.service, guildId, this.publicUrl)),
    );
  }

  public stop(): void {
    for (const timer of this.pending.values()) {
      clearTimeout(timer);
    }
    this.pending.clear();
  }

  private schedule(guildId: string): void {
    if (this.pending.has(guildId)) {
      return;
    }

    const timer = setTimeout(() => {
      this.pending.delete(guildId);
      void this.flush(guildId);
    }, UPDATE_DELAY_MS);
    timer.unref();
    this.pending.set(guildId, timer);
  }

  private async flush(guildId: string): Promise<void> {
    const panel = this.service.getPanel(guildId);
    if (panel === null) {
      return;
    }

    const message = renderPanel(this.service, guildId, this.publicUrl);
    const print = fingerprint(message);
    if (this.lastSent.get(guildId) === print) {
      return;
    }

    try {
      const channel = this.client.channels.cache.get(panel.channelId);
      if (channel?.isTextBased() !== true) {
        throw new Error('Panel channel is gone.');
      }

      await channel.messages.edit(panel.messageId, message);
      this.lastSent.set(guildId, print);
    } catch (error: unknown) {
      // Deleted message, deleted channel, or lost access: stop maintaining it.
      logger.debug(`Dropping panel for guild ${guildId}: ${String(error)}`);
      this.service.setPanel(guildId, null);
      this.lastSent.delete(guildId);
    }
  }
}
