# AGENTS.md

## Mandatory Pre-Commit Verification

Before **every** git commit or pull request, you **must** run the Node check script and ensure it passes cleanly:

- Pre-commit check (fast local gate):
  ```bash
  npm run check:precommit
  ```
- Full one-click check (matches PR CI, including production build and Playwright E2E):
  ```bash
  npm run check
  ```

Do not skip or bypass failing checks. If any layer fails, fix the root cause and re-run until the command exits with code `0`.

## Layered Check Script (`scripts/check.mjs`)

You can invoke presets or combine individual layers in a single command (`node scripts/check.mjs [preset|layer...]`):

| Command | Layers Executed |
| --- | --- |
| `npm run check` / `npm run check:ci` | `comments`, `lines`, `deps`, `typecheck`, `build`, `unit`, `property`, `e2e` |
| `npm run check:precommit` | `comments`, `lines`, `deps`, `typecheck`, `unit`, `property` |
| `npm run check:static` | `comments`, `lines`, `deps`, `typecheck` |
| `npm run check:comments` | `comments` |
| `npm run check:lines` | `lines` |
| `npm run check:deps` | `deps` |
| `node scripts/check.mjs --list` | Lists all available presets and atomic layers |

Atomic layers: `comments`, `lines`, `deps`, `typecheck`, `build`, `unit`, `property`, `e2e`.

## Hard Quality Gates

1. **Comment Ratio (`< 0.5%`)**
   - Aggregate comment lines across `src/`, `scripts/`, and `tests/` (excluding `src/core/vendor/` and TypeScript triple-slash directives) must stay strictly below `0.5%`.
   - Keep code self-explanatory; only write brief comments for non-obvious invariants.
2. **No God Files (Hard Line Limits)**
   - Source and script files (`src/`, `scripts/`): maximum **600 lines** per file.
   - Test files (`tests/`): maximum **800 lines** per file.
   - Split modules along cohesive responsibilities before approaching the limit.
3. **Unidirectional Dependencies & Zero Cycles (`deps`)**
   - Strictly acyclic import graph across `src/` (zero circular dependencies, including TypeScript type imports).
   - Unidirectional layering enforced by `.dependency-cruiser.mjs`, `tsconfig.core.json`, and `tests/unit/architecture.test.ts`:
     - `src/core/`: `vendor` <- `protocol` <- (`ports`, `session-state`) <- `engine`; never imports `adapters/`, `server/`, `web/`, `node:*`, or runtime frameworks.
     - `src/adapters/<name>/`: depends only on `src/core/` and itself; never imports sibling adapters, `server/`, or `web/`.
     - `src/server/app.ts`: depends only on `src/core/ports/` and `src/core/protocol.ts`.
     - `src/web/`: `lib` / `context` / `adapters` <- `hooks` <- `components` <- `App.tsx` <- `main.tsx`; never imports backend `adapters/`, `server/`, or `core/engine/`.
     - Composition roots (`src/server/index.ts`, `src/web/main.tsx`) may not be imported by any module.
4. **PR CI & One-Click Auto-Merge (`scripts/pr-flow.mjs`)**
   - `.github/workflows/ci.yml` runs `npm run check:ci` automatically on every pull request, followed by automatic sharded mutation testing (up to 16 parallel shards via `scripts/mutation-shards.mjs`).
   - Do **not** run mutation testing locally or in local pre-commit checks; mutation testing runs exclusively in GitHub Actions CI.
   - After obtaining user approval for git push / PR / merge, use `npm run pr:flow` (`node scripts/pr-flow.mjs`) to validate English Conventional Commits and PR title/body (`## Why`, `## What`, `## How`, `## Tests`), run local pre-commit checks, push the feature branch, create/reuse the PR, wait for all chained GitHub Actions CI & mutation shards to pass, auto-merge to `master`, and sync the local base branch. Use `--validate-only` to check commit/PR format locally or `--wait-only` to wait for CI without merging.
