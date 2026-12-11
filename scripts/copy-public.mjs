// Copies the control room's static files next to the compiled server.
import { cpSync, rmSync } from 'node:fs';

rmSync('dist/web/public', { recursive: true, force: true });
cpSync('src/web/public', 'dist/web/public', { recursive: true });
