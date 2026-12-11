import {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';
import { AppConfig } from '../../config';
import { SoundscapeService } from '../../core/soundscape-service';
import { Actor } from '../../types';
import { PanelManager } from '../panel-manager';

export interface BotContext {
  readonly service: SoundscapeService;
  readonly config: AppConfig;
  readonly panels: PanelManager;
  /**
   * Interactions the wake Lambda already acknowledged on our behalf while the
   * server was starting. Keyed by interaction id.
   */
  readonly preDeferred: Set<string>;
}

/** A slash command call, already resolved to a server and a permission level. */
export interface Invocation {
  readonly interaction: ChatInputCommandInteraction<'cached'>;
  readonly guildId: string;
  readonly actor: Actor;
  /** The voice channel the caller is sitting in, if any. */
  readonly voiceChannelId: string | null;
  readonly context: BotContext;
}

export interface Command {
  readonly data:
    | SlashCommandBuilder
    | SlashCommandOptionsOnlyBuilder
    | SlashCommandSubcommandsOnlyBuilder;
  run(invocation: Invocation): Promise<void>;
  autocomplete?(
    interaction: AutocompleteInteraction<'cached'>,
    context: BotContext,
  ): Promise<void>;
}
