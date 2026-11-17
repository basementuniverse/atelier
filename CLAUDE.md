# Atelier: notes for Claude

Atelier is a local MCP server for 2D game art. Read **docs/SPEC.md** before making changes. It covers the architecture, the data model, what Phases 0–10 built, the provider details and what is still unverified live. **docs/SETUP.md** is the user-facing install guide; update it whenever setup steps change. **docs/guide/** holds the user-facing tutorials and recipes. When you add, rename or change a tool, its parameters or a workflow, update the matching guide page and `docs/guide/reference.md`, and move features from "What's coming" in `docs/guide/README.md` once they're built.

- **Commands:** `npm test` (vitest, no network), `npm run typecheck`, `npm run build`, `npm run dev -- <cmd> --project <game>`.
- **stdout is the MCP transport.** Log via `log()` from `src/core/env.ts` (stderr) only.
- **Persisted JSON** goes through the zod schemas in `src/core/schema.ts`. Never modify `assets/*/sources/`.
- **New providers:** implement `Provider` (`src/providers/provider.ts`), register in `registry.ts`, take an injectable `fetch`, and get a fake-API test like `test/fakes.ts` + `test/ludo.test.ts`.
- **Paid calls go through `runOp`** in `src/core/pipeline.ts` (budget check, `sources/`, provenance, cost ledger, pending job). Never call provider generation methods straight from a tool.
- **Network failures must not lose or duplicate paid work:** provider HTTP goes through `fetchWithRetry` (never resends a POST that may have arrived), polling through `pollJobs` (transient errors leave jobs pending), and multi-request ops through `submitEach`.
- **Asset edits from tools or the web app go through `Project.editAsset`**, which records them in provenance (only when something changed) so stale exports are detected; mark records that leave the export unchanged `affectsExport: false`.
- **Human steps never wait inside the tool:** `human_*` return the URL at once; `job_wait` collects.
- **State:** jobs, ledger and human requests live in SQLite (`node:sqlite`, `art/.atelier/atelier.db`). The web client in `web/` is plain ES modules (Preact + htm via import map), no build step.
- **Credentials** live only in the gitignored `.env`. Never print, log or commit keys.
- **3D motions** (Phase 8) are VRM humanoid rotations; every importer goes through `retarget()` in `src/core/retarget.ts`. The shared library is `$ATELIER_LIBRARY_DIR` (tests point it at a temp dir in `test/setup.ts`; scratch scripts must too).
- **Rigged models** (Phase 9) are posed by `web/render/skin.js` (linear blend skinning) and `src/core/rigmodel.ts`; motions reach a rig through `restAlignment()` in `retarget.ts`, the same alignment imports use.
- **3D renders** come from `web/render/` (plain JS with `.d.ts`, imported by Node and by the browser). Anything that becomes or judges a frame uses `raster.js`; three.js is only the Model page's orbit view.
- **Widgets** (Phase 10, MCP Apps): `web/ui/` modules are shared by the web app and the one `ui://` widget document, which `src/mcp/bundle.ts` links when served. They may import only `preact`, `preact/hooks`, `htm`, `@modelcontextprotocol/ext-apps` (widget.js) and each other, with imports at the top and `export` on declarations. No `vh` sizes in them. Keep `structuredContent` free of images (widgets fetch pictures through the app-only `ui_*` tools in `src/mcp/apps.ts`), and keep every tool's text result as it was. Check widgets on the web app's `/widgets` page.
- **The target game components** are at `~/Projects/game-components`. Check export formats against their source (`content-manager`, `texture-atlas`, `sprite`, `tile-map`, `animation`).
