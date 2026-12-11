import { Readable } from 'node:stream';
import {
  AudioPlayer,
  StreamType,
  VoiceConnection,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';
import { Client } from 'discord.js';
import * as logger from '../util/logger';
import { FRAME_BYTES, FRAME_MS } from './mixer';

/** A live connection to one voice channel that can play a PCM stream. */
export interface VoiceLink {
  readonly channelId: string;
  /** Move to another voice channel in the same server. */
  moveTo(channelId: string): Promise<void>;
  /** Play a 48 kHz stereo s16le stream, replacing whatever was playing. */
  play(stream: Readable): void;
  destroy(): void;
  /** Called once if the connection dies without `destroy()` being asked for. */
  onLost(listener: () => void): void;
}

export interface VoiceGateway {
  join(guildId: string, channelId: string): Promise<VoiceLink>;
}

export class VoiceJoinError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'VoiceJoinError';
  }
}

const READY_TIMEOUT_MS = 15_000;
const RECONNECT_TIMEOUT_MS = 5_000;

class DiscordVoiceLink implements VoiceLink {
  private readonly player: AudioPlayer = createAudioPlayer();

  private readonly lostListeners: (() => void)[] = [];

  private closing = false;

  constructor(
    private readonly guildId: string,
    private readonly connection: VoiceConnection,
  ) {
    connection.subscribe(this.player);

    this.player.on('error', (error) => {
      logger.error(`Audio player error in guild ${guildId}.`, error);
    });

    connection.on(VoiceConnectionStatus.Disconnected, () => {
      void this.recover();
    });

    connection.on(VoiceConnectionStatus.Destroyed, () => {
      this.player.stop(true);
      if (this.closing) {
        return;
      }

      logger.warn(`Voice connection lost in guild ${guildId}.`);
      for (const listener of this.lostListeners) {
        listener();
      }
    });
  }

  public get channelId(): string {
    return this.connection.joinConfig.channelId ?? '';
  }

  public async moveTo(channelId: string): Promise<void> {
    this.connection.rejoin({ channelId, selfDeaf: true, selfMute: false });
    try {
      await entersState(
        this.connection,
        VoiceConnectionStatus.Ready,
        READY_TIMEOUT_MS,
      );
    } catch (error: unknown) {
      throw new VoiceJoinError(
        'I could not move to that voice channel. Check that I can Connect and Speak there.',
        error,
      );
    }
  }

  public play(stream: Readable): void {
    this.player.play(
      createAudioResource(stream, { inputType: StreamType.Raw }),
    );
  }

  public destroy(): void {
    this.closing = true;
    this.player.stop(true);
    if (this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      this.connection.destroy();
    }
  }

  public onLost(listener: () => void): void {
    this.lostListeners.push(listener);
  }

  /**
   * A Disconnected state is either Discord moving us (it recovers on its own
   * within a few seconds) or a real kick. Wait briefly, then give up.
   */
  private async recover(): Promise<void> {
    try {
      await Promise.race([
        entersState(
          this.connection,
          VoiceConnectionStatus.Signalling,
          RECONNECT_TIMEOUT_MS,
        ),
        entersState(
          this.connection,
          VoiceConnectionStatus.Connecting,
          RECONNECT_TIMEOUT_MS,
        ),
      ]);
    } catch {
      if (this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
        this.connection.destroy();
      }
    }
  }
}

export class DiscordVoiceGateway implements VoiceGateway {
  constructor(private readonly client: Client) {}

  public async join(guildId: string, channelId: string): Promise<VoiceLink> {
    const guild = this.client.guilds.cache.get(guildId);
    if (guild === undefined) {
      throw new VoiceJoinError('I am not in that server any more.');
    }

    const connection = joinVoiceChannel({
      guildId,
      channelId,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
    });

    try {
      await entersState(
        connection,
        VoiceConnectionStatus.Ready,
        READY_TIMEOUT_MS,
      );
    } catch (error: unknown) {
      connection.destroy();
      throw new VoiceJoinError(
        'I could not connect to that voice channel. Check that I can Connect and Speak there.',
        error,
      );
    }

    logger.info(`Voice ready in guild ${guildId}, channel ${channelId}.`);
    return new DiscordVoiceLink(guildId, connection);
  }
}

/**
 * A stand-in voice link for demo mode and tests: it drains audio at real-time
 * pace and throws it away, so everything upstream behaves as if it were live.
 */
export class NullVoiceGateway implements VoiceGateway {
  public framesPlayed = 0;

  public async join(
    _guildId: string,
    initialChannelId: string,
  ): Promise<VoiceLink> {
    let channelId = initialChannelId;
    let timer: NodeJS.Timeout | null = null;
    const stopDraining = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    return {
      get channelId(): string {
        return channelId;
      },
      moveTo: async (nextChannelId: string): Promise<void> => {
        channelId = nextChannelId;
      },
      play: (stream: Readable): void => {
        stopDraining();
        timer = setInterval(() => {
          if (stream.readableEnded || stream.destroyed) {
            stopDraining();
            return;
          }

          if (stream.read(FRAME_BYTES) !== null) {
            this.framesPlayed += 1;
          }
        }, FRAME_MS);
        timer.unref();
      },
      destroy: stopDraining,
      onLost: (): void => undefined,
    };
  }
}
