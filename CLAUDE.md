# Atelier: notes for Claude

Atelier is a local MCP server for 2D game art. Read **docs/SPEC.md** before making changes. It covers the architecture, the data model, what Phase 0 built, the provider details and the Phase 1+ plan. **docs/SETUP.md** is the user-facing install guide; update it whenever setup steps change.

- **Commands:** `npm test` (vitest, no network), `npm run typecheck`, `npm run build`, `npm run dev -- <cmd> --project <game>`.
- **stdout is the MCP transport.** Log via `log()` from `src/core/env.ts` (stderr) only.
- **Persisted JSON** goes through the zod schemas in `src/core/schema.ts`. Never modify `assets/*/sources/`.
- **New providers:** take an injectable `fetch` and get a fake-API test like `test/pixellab.test.ts`.
- **Credentials** live only in the gitignored `.env`. Never print, log or commit keys.
- **The target game components** are at `~/Projects/game-components`. Check export formats against their source (`content-manager`, `texture-atlas`, `sprite`, `tile-map`, `animation`).
