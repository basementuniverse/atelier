# Architecture

How Atelier is built, for people working on it. To use it, see the [guide](guide/README.md).

Comments in the code cite a SPEC by section and phase. That's the design record Atelier was built from. It's no longer kept in the repo, but its last version is in the git history (`docs/SPEC.md`).

## The shape of it

```
 Claude (MCP client)                    You (a browser)
      │ tool calls (stdio)                    │ picks, reviews, edits (HTTP, with a token)
┌─────▼────────────────────────────────────────▼──────────────┐
│ Atelier: one Node process per game                          │
│  MCP tools  │ web app on 127.0.0.1                          │
│  ───────────┴────────────────────────────────────────────── │
│  provider router │ image and 3D work (local) │ QA │ export  │
└───────┬──────────────────────────────────────┬──────────────┘
        │ REST                                 │ files
  PixelLab · Ludo · OpenAI · Replicate · fal   <game>/art/
```

- **Files are the truth.** Assets, style, tasks and provenance are plain files in the game's `art/` folder, checked in with it. SQLite (`node:sqlite`, gitignored) holds only jobs, the cost ledger, human requests and runs.
- **What can be computed isn't stored.** An asset's stage, its next steps, and stale exports are worked out from disk.
- **Recipes, not edits.** Effects, pixelating, normal maps and mirroring are settings on the asset that `normalise_frames` applies again every time, so regenerating a frame loses nothing.
- **Deterministic work is local and free.** Only drawing goes to providers.

## Where things are

| Path | Holds |
| --- | --- |
| `src/cli.ts` | The `atelier` command |
| `src/mcp/` | Tool registrations (`server.ts` and one file per area), their annotations, the widget document |
| `src/core/` | Everything else: projects, assets, the paid pipeline, normalising, QA, skeletons, motions, models, kits, tasks, recipes |
| `src/providers/` | One client per provider behind one `Provider` interface, and the router |
| `src/image/` | Pixel work: decoding, fitting, effects, palettes, sheets |
| `src/export/` | Sheets, content lists, preview pages |
| `src/web/` | The web app's server, its access token, the assistant's routes |
| `web/` | The web app: plain ES modules (Preact and htm through an import map), no build step |
| `web/ui/` | Parts shared by the web app and the widgets |
| `web/render/` | The software renderer, shared by Node and the browser, so both draw the same pixels |
| `web/*-runtime.js` | Small runtimes copied into games that use cut-outs or kits |
| `test/` | vitest, with fake providers. No network, no keys |

## Rules that matter

**Money**

- Every paid call goes through `runOp` (`src/core/pipeline.ts`): the budget is checked, the request and response are saved to `sources/`, the cost goes in the ledger, and an unfinished job stays pending. Never call a provider's generation methods straight from a tool.
- A POST that may have arrived is never resent (`fetchWithRetry`), and a job that can't be polled stays pending (`pollJobs`).
- Every tool says what it changes and costs in `src/mcp/annotations.ts`; the server refuses to register one that doesn't.

**Safety**

- A game's files are untrusted. Nothing in its repo may choose a program to run, or start a run by itself (`MACHINE_ONLY` in `src/core/schema.ts`).
- The web API needs the project's token (`src/web/access.ts`). A game's own code (its packages, anything in `art/`) never runs on the web app's origin: use a sandboxed frame.
- Keys are read from the user's `.env` or the environment, and never printed, logged or written to a project.

**Data**

- Persisted JSON goes through the zod schemas in `src/core/schema.ts`.
- `assets/*/sources/` is never modified.
- Asset edits go through `Project.editAsset`, which records them, so stale exports are noticed.
- Paths in records use `/` on every system.

**Protocol**

- stdout is the MCP transport. Log with `log()` (stderr).
- A tool that needs a person returns a link at once and never waits; `job_wait` collects the answer.
- Widgets are extras: every tool's text and images must make sense without one.

## Adding things

- **A tool:** register it in `src/mcp/`, list it in `annotations.ts`, test it, and add it to the [tool reference](guide/reference.md) and the guide page it belongs to. A read-only tool must write nothing; `test/annotations.test.ts` runs each one to check.
- **A provider:** implement `Provider` (`src/providers/provider.ts`), register it in `registry.ts`, take an injectable `fetch`, and write a test against a fake, like `test/ludo.test.ts` with `test/fakes.ts`. Mark its routes experimental in the guide until they've been run against a real account.
- **A page in the web app:** add it to `web/pages/` and to `test/routes.test.ts`, which renders every route. Call the API with `apiHeaders()` from `web/session.js`.

## Commands

```bash
npm test                 # vitest, no network
npm run typecheck
npm run build
npm run dev -- status --project ../some-game   # run the CLI from source
npm run check:package    # what npm would publish is complete
npm run smoke            # install the packed package in a temp folder and use it
```

CI runs all of these on Linux, macOS and Windows. A GitHub release publishes to npm (`.github/workflows/publish.yml`).
