import { helpCommand, settingsCommand } from './admin';
import { sceneCommand } from './scenes';
import { soundsCommand } from './sounds';
import {
  leaveCommand,
  paceCommand,
  pauseCommand,
  startCommand,
  soundboardCommand,
  soundscapeCommand,
  volumeCommand,
} from './transport';
import { Command } from './types';

export const COMMANDS: readonly Command[] = [
  soundscapeCommand,
  startCommand,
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
