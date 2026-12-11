# Development Standards

## TypeScript

- **Strict mode** enabled (`"strict": true` in tsconfig.json).
- **ES2022** target with **Node16** module resolution.
- Prefer `interface` for object shapes, `type` for unions and intersections.
- Use `const` by default. Use `let` only when reassignment is necessary.
  Never use `var`.
- Prefer `async/await` over raw Promises. Avoid `.then()` chains.
- Use early returns to reduce nesting.
- Explicit return types on exported functions. Inferred types for internal/local
  functions are fine.
- No `any`. Use `unknown` when the type is genuinely unknown, then narrow.

## Naming Conventions

| Entity          | Convention       | Example                     |
|-----------------|------------------|-----------------------------|
| Files           | kebab-case       | `sound-library.ts`          |
| Classes         | PascalCase       | `SessionManager`            |
| Interfaces      | PascalCase       | `GuildConfig`               |
| Functions       | camelCase        | `getRandomSound()`          |
| Constants       | UPPER_SNAKE_CASE | `DEFAULT_MIN_INTERVAL`      |
| Variables       | camelCase        | `soundFiles`                |
| Type parameters | Single uppercase | `T`, `K`                    |

## Project Structure

See the directory map in `ARCHITECTURE.md`. The rules that matter:

- **`src/core/` and `src/domain/` never import discord.js or express.** They
  talk to Discord through the `DiscordDirectory` and `VoiceGateway`
  interfaces.
- **Every user action is a method on `SoundscapeService`.** Discord and web
  code translate and render; they do not contain rules.
- Services are plain classes wired in `src/index.ts`. No singletons.

## Dependency Injection (Lightweight)

Services receive their dependencies via constructor parameters rather than
importing singletons. This keeps the code testable and makes dependencies
explicit. The composition root is `src/index.ts` where everything is wired up.

```typescript
// Good - explicit dependency
class SessionManager {
  constructor(
    private soundLibrary: SoundLibrary,
    private configService: ConfigService,
  ) {}
}

// Avoid - hidden singleton
import { soundLibrary } from './sound-library';
class SessionManager {
  doThing() { soundLibrary.pick(); }
}
```

## Error Handling

- Use typed Error subclasses for domain errors (e.g., `SoundNotFoundError`).
- Catch errors at command boundaries (the command handler) and respond with
  user-friendly messages.
- Let unexpected errors bubble up to the global `unhandledRejection` handler
  which logs and optionally notifies.
- Never swallow errors silently. At minimum, log them.

## Logging

- Use a simple logger utility (`src/util/logger.ts`) that wraps `console` with
  prefixed levels: `info`, `warn`, `error`, `debug`.
- Debug logging gated behind an env var (`LOG_LEVEL=debug`).
- Log at service boundaries: when a session starts/stops, when a sound plays,
  when config changes. Not on every function call.

## Code Style (ESLint + Prettier)

- ESLint 9 flat config with `@typescript-eslint/recommended`.
- Prettier defaults with these overrides:
  - `singleQuote: true`
  - `trailingComma: 'all'`
  - `printWidth: 80`
  - `semi: true`
- Run `npm run lint` before committing. Lint errors are blockers.

## Git

- Conventional commit messages: `feat:`, `fix:`, `chore:`, `docs:`, `refactor:`.
- Small, focused commits. One logical change per commit.
- `main` branch is always runnable.

## Environment Configuration

All runtime configuration comes from environment variables, read once in
`src/config.ts`. `.env.example` is the reference list; keep it in step with
`loadConfig`. `npm run dev` and `npm start` load `.env` if it exists.

## Testing

- Vitest. `npm test` must pass before merging, along with `npm run lint` and
  `npm run typecheck`.
- Test behaviour through `SoundscapeService` or the HTTP API where possible,
  using `tests/helpers/harness.ts` (in-memory database, demo directory, fake
  decoder). Reserve unit tests for pure logic such as pace curves and the
  mixer.
- Nothing in the suite may contact Discord.
