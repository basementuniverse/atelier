# Atelier

A local MCP server for producing 2D game art with AI. It owns everything that makes the art belong to *your* game: the style guide, the asset records, frame normalisation, QA and export to the `@basementuniverse` packages. Image generation is delegated to providers (PixelLab today; Ludo, OpenAI and Replicate next).

> **Status: Phase 0.** PixelLab characters + animations, local import, normalisation, contact sheets, export, preview page.
>
> - **[docs/SETUP.md](docs/SETUP.md)**: step-by-step installation, API keys (PixelLab, Ludo, OpenAI), connecting to Claude, first run.
> - **[docs/SPEC.md](docs/SPEC.md)**: architecture, data model, provider notes, roadmap (Phase 1+).

## Setup

```bash
cd ~/Projects/atelier
npm install          # also builds dist/
npm link             # puts `atelier` on your PATH
cp .env.example .env # then paste API keys into .env
```

**All credentials live in one file: `.env` in this folder** (gitignored). Override the location with `ATELIER_ENV_FILE`.

### Connect it to Claude

Atelier serves one game project per server process. The project defaults to the current directory, so in a game repo:

```bash
cd ~/Projects/my-game
claude mcp add atelier -- atelier mcp
```

Or check a `.mcp.json` into the game repo:

```json
{ "mcpServers": { "atelier": { "command": "atelier", "args": ["mcp"] } } }
```

Without `npm link`: `"command": "node", "args": ["/home/gordon/Projects/atelier/dist/cli.js", "mcp", "--project", "/path/to/game"]`. `npx /home/gordon/Projects/atelier mcp` also works, but starts more slowly.

## How a game project is laid out

```
<game>/art/
  atelier.json                 export settings (image URL prefix, processor names)
  style/style-guide.json       render style, prompt prefix, palette, resolution, PixelLab style
  style/refs/                  reference images
  assets/<id>/asset.json       canvas, pivot, baseline, directions, mirror map, animations
  assets/<id>/sources/         untouched provider downloads + requests/responses (gitignored)
  assets/<id>/raw/<anim>/<dir>/0001.png     frames as generated or imported
  assets/<id>/frames/<anim>/<dir>/0001.png  normalised frames (fixed canvas, pivot, baseline)
  exports/<id>/                sheet PNG, content list fragment, preview page
  .atelier/provenance.jsonl    every generation and operation
```

## The Phase 0 workflow

1. `project_init`, then `style_guide_update` (prompt prefix, `providerStyle.pixellab` outline/shading/detail/view, `resolution`).
2. `asset_create` with a canvas, directions (`"8"`, `"4"`, `"side"`, `"1"` or a list) and mirroring. By default east-facing directions are flips of west-facing ones, which saves generations. Turn it off (`mirror: false`) for asymmetric designs, e.g. a sword in one hand.
3. `generate_character` gives single-frame poses in every direction (animation `stand`).
4. `animate_from_prompt` with `{ animation: "walk", action: "...", frames: 8 }` or a PixelLab template such as `walking-8-frames`.
5. `normalise_frames` aligns each set to the pivot and baseline. It returns a drift report and a contact sheet with the pivot (blue) and baseline (red).
6. `export_asset` writes `exports/<id>/<id>.png`, `<id>.content.json` and `<id>.preview.html`.

`import_frames` brings in existing PNGs or slices a sprite sheet, so steps 5–6 work on art from anywhere.

Long generations don't block. If a provider is still working when `timeoutSec` runs out, the job stays in `assets/<id>/pending.json`, and `asset_collect` picks it up later.

### Using an export in a game

Merge `<id>.content.json` into the game's content list. It is three items, in the order `content-manager` needs:

```ts
ContentManager.initialise({
  processors: {
    textureAtlas: textureAtlasContentProcessor, // names configurable in art/atelier.json
    sprite: spriteOptionsContentProcessor,
  },
});
await ContentManager.load([...content, ...heroContent]);
const hero = new Sprite(ContentManager.get('hero-sprite'));
```

- The sheet is a uniform grid: one cell is the asset canvas, there is one row per animation × direction, and frames run left to right.
- Frames are named `hero-atlas_walk_s-1 … -8` after the atlas processor runs. A single-frame pose is `hero-atlas_stand_s`.
- The sprite's `origin` is the asset pivot, so `sprite.position` is where the feet are.
- Mirrored directions are baked into the sheet, because `sprite` has no flip option.

Open `<id>.preview.html` straight from disk to see every animation playing through the real packages. It loads them from the game's `node_modules`, then from `ATELIER_GAME_COMPONENTS`, then from unpkg. `node scripts/verify-preview.mjs <preview.html>` checks a preview headlessly; it needs Playwright.

## CLI

```
atelier mcp | init | status | normalise <asset> | sheet <asset> | export <asset> | balance   [--project <dir>]
```

## Development

```bash
npm test            # vitest: normalisation, PixelLab pipeline against a mocked API, export naming, MCP tools
npm run typecheck
npm run dev -- status --project ../some-game
```

Logs go to stderr only, because stdout is the MCP transport.

## Licensing reminders

- **PixelLab:** generated assets are cleared for commercial use in shipped games, but **using PixelLab output to train other AI models is prohibited**. Never feed PixelLab sprites into a style-training step on another service, such as a trained Scenario model or a LoRA.
- Check each provider's terms before adding it. Record anything notable here.

## Provider notes

- **PixelLab** (`https://api.pixellab.ai/v2`). Characters use `/create-character-with-{4,8}-directions` and animations use `/animate-character` (v3 custom or template mode), polled through `/background-jobs/{id}`. Response shapes are parsed defensively, and if a job returns no direction-keyed images, Atelier falls back to the character ZIP. Raw requests and responses are saved under `sources/`, so any mismatch with the live API is easy to see. v3 animations include the reference frame first; Atelier drops it unless `keepFirstFrame` is set.
