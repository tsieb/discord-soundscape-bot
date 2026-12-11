import { helpCommand, settingsCommand } from './admin';
import { sceneCommand } from './scenes';
import { soundsCommand } from './sounds';
import {
  leaveCommand,
  paceCommand,
  pauseCommand,
  playCommand,
  soundboardCommand,
  soundscapeCommand,
  volumeCommand,
} from './transport';
import { Command } from './types';

export const COMMANDS: readonly Command[] = [
  soundscapeCommand,
  playCommand,
  pauseCommand,
  leaveCommand,
  volumeCommand,
  paceCommand,
  sceneCommand,
  soundsCommand,
  soundboardCommand,
  settingsCommand,
  helpCommand,
];
