# Atelier

A local MCP server for producing 2D game art with AI. It owns everything that makes the art belong to *your* game: the style guide, the asset records, frame normalisation, QA and export to the `@basementuniverse` packages. Image generation is delegated to providers: PixelLab for pixel art, Ludo for painted and pre-rendered styles, and OpenAI as a fallback. Atelier routes each call by the style guide's `render` and records every call's cost.

> **Status: Phases 0–4 complete; Phases 5–10 built.** PixelLab, Ludo, OpenAI and Replicate have run live, and exports have played in a real game. Phase 0 built PixelLab characters and animations, local import, normalisation, contact sheets, export and preview. Phase 1 added:
>
> - Ludo and OpenAI adapters, and routing between providers;
> - a SQLite job queue, budgets and a cost ledger;
> - variations and picking, rotations, edits and background removal;
> - palette extraction and quantising, walk-cycle QA and GIF previews;
> - project export, and a companion web app for picks and reviews.
>
> Phase 2 added:
>
> - Replicate, for splitting mockups into layers and cutting props out of them;
> - a mask painter;
> - outlines, shadows, hit flashes, silhouettes and palette swaps;
> - collision shapes;
> - tilesets with `tile-map` export.
>
> Phase 3 added shared skeletons with walk, run and idle templates, `animate_from_skeleton` (PixelLab), a skeleton editor in the web app, and QA of how closely frames follow their skeleton.
>
> Phase 4 added cut-out characters, moved at runtime through `@basementuniverse/animation`, normal maps, from a free bevel or measured depth, and 2D → 3D proxy rotation.
>
> Phase 5 added the task queue (work written in the web app for Claude to do later, within a budget), Phase 6 visual tasks (marks, masks and paint-overs on frames, before/after review with one-click revert), and reference images (cut-outs, variations, turnarounds and poses).
>
> Phase 7 adds 3D models of assets: the game's camera as numbers (`style.view`), image → 3D through fal (TRELLIS.2, Hunyuan3D, SAM 3D) or Ludo, fitting a model to the view its sprite was drawn at, rendering any number of directions (16, 32) with one scale and footprint, normals from the model, and a Model page with a box editor. Renders come from one deterministic software renderer shared by the tools and the web app. fal hasn't been run live yet.
>
> Phase 8 adds 3D motions: a motion library shared by every game, imported from BVH, FBX, GLB, VRMA, SMPL or Meshy's library and retargeted to VRM humanoid bones, then drawn on any character in any direction (PixelLab keypoints with depth order, cut-outs, or a mannequin video for Ludo), with a Motions page to preview and edit them.
>
> Phase 9 adds animated 3D characters: an asset's model rigged by Ludo or Meshy, playing library motions (free, retargeted in Atelier) or Ludo's preset and prompted clips (quadrupeds too), rendered per direction with per-frame normals, or handed to Ludo as a video or to PixelLab as keypoints.
>
> Phase 10 adds widgets (MCP Apps): in Claude Desktop's chat, frames play, variations are picked, assets reviewed, a queue run planned and an export played through the real packages, inline in the conversation with no browser. Clients without widgets get the same text and links as before. It also finished Phase 1's leftovers: an Export preview page in the web app, and attachment points that move frame by frame (following a skeleton joint, for a sword in a swinging hand).

> Phase 11 fixes what the Recycling Centre's character QA found: Ludo's lengths checked per model before anything is sent (with `fitDuration` to play a short loop slowed to one it takes), QA retries that say what to keep and redraw jumpy loops in the same call, contacts from the motion, a server version that follows the tool schemas, and a check for one arm held out. It also adds a camera per kind of asset (`style.views`), so props and vehicles can be drawn from higher up than characters, a fit that searches the whole turn when a hand-set front doesn't match, and the logo.

> Phase 12 adds the workflow spine: every asset has a stage (concept → still → directions → model → animated → checked → approved → exported), `next_steps` says what each needs, and the proven pipelines are recipes, from a button in the web app or a slash command in Claude (`new-prop`, `new-character`, `add-animation`, `fix-loop`, `vehicle-directions`, `audit-asset`, `what-next`). The web app is rebuilt round them: Home, Direction, Production (a board by stage), Studios, Work, Ship and Settings, with the Asset page in tabs. Claude reads a playbook of what the live runs taught.

> Phase 13 adds Character Studio: character kits that make many people from a few bodies, one bare head and parts painted over it. Each frame's head is found from the rig and the bare head is locked on, so heads never drift in size. Parts go on with z-order per direction and hats over hair, and a sweep checks random villagers in every frame. The kit exports with tint layers and a `KitSprite` runtime, and the Studio page shows it all live.

**Documentation:**

- **[docs/SETUP.md](docs/SETUP.md)**: step-by-step installation, API keys (PixelLab, Ludo, OpenAI, Replicate, fal), connecting to Claude, first run.
- **[docs/guide/](docs/guide/README.md)**: **start here to learn Atelier.** Tutorials and recipes with example prompts: art direction, characters, props and mockups, tilesets, effects, review and export, skeletons, the task queue, references, 3D models, 3D motions, animated 3D characters, widgets, stages, next steps and recipes, and character kits.
- **[docs/SPEC.md](docs/SPEC.md)**: architecture, data model, provider notes, roadmap.

## Setup

```bash
npm install -g @basementuniverse/atelier
atelier env          # creates ~/.config/atelier/.env; paste API keys into it
```

(The unscoped `atelier` on npm is an unrelated package.) **All credentials live in that one file**, outside every game's repo. Override the location with `ATELIER_ENV_FILE`. New projects start with spending caps (`budgets` in `art/atelier.json`). To run from source, see [SETUP.md](docs/SETUP.md).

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

Without a global install: `"command": "npx", "args": ["-y", "@basementuniverse/atelier", "mcp", "--project", "/path/to/game"]`.

For widgets, add that form (with `--project`) to Claude Desktop's chat, one entry per game: see [SETUP.md](docs/SETUP.md) step 6.

## How a game project is laid out

```
<game>/art/
  atelier.json                 export settings (image URL prefix, processor names)
  style/style-guide.json       render style, prompt prefix, palette, resolution, PixelLab style
  style/refs/                  reference images
  assets/<id>/asset.json       canvas, pivot, baseline, directions, mirror map, animations
  assets/<id>/sources/         untouched provider downloads + requests/responses (gitignored)
  assets/<id>/raw/<anim>/<dir>/0001.png     frames as generated or imported
  assets/<id>/frames/<anim>/<dir>/0001.png  normalised frames (fixed canvas, pivot, baseline, effects)
  assets/<id>/base/            normalised frames before effects (only while an asset has some)
  exports/<id>/                sheet PNG, content list fragment, preview page
  assets/<id>/candidates/      variations waiting to be picked
  assets/<id>/layers/<genId>/  layers from decompose_layers (full-size, aligned with the source)
  assets/<id>/masks/           masks painted in the web app (white = change), for edit_image
  .atelier/provenance.jsonl    every generation and operation
  .atelier/atelier.db          jobs, cost ledger, human requests (gitignored)
```

## The workflow

1. `project_init`, then `style_guide_update` (render, prompt prefix, `providerStyle.pixellab/ludo/openai`, `resolution`, palette), and `project_config_update` for budgets.
2. `asset_create` with a canvas, directions (`"8"`, `"4"`, `"side"`, `"1"` or a list) and mirroring. By default east-facing directions are flips of west-facing ones, which saves generations; `mirror: "generate"` draws every direction for asymmetric designs, e.g. a sword in one hand. The project default is `defaults.mirror` in `atelier.json`, `asset_set_mirror` changes an existing asset, and Atelier warns when a character it generated doesn't look symmetric.
3. `generate_character` gives single-frame poses in every direction (animation `stand`). PixelLab makes a persistent character; other providers draw the front view and rotate it. Or use `generate_variations` → `candidate_select` / `human_pick` → `generate_rotation` to choose the look first.
4. `animate_from_prompt` with `{ animation: "walk", action: "...", frames: 8 }`, or a PixelLab template such as `walking-8-frames`. Ludo animates each direction's standing pose instead. `animate_from_keyframes` interpolates between frames.
5. `normalise_frames` aligns each set to the pivot and baseline. It returns a drift report and a contact sheet with the pivot (blue) and baseline (red), and quantises to the palette if the style guide says so.
6. `qa_report` / `qa_walk_cycle` check it (`clean_strays` removes detached specks); `human_review` asks you to approve it in the web app.
7. `export_asset` writes `exports/<id>/<id>.png`, `<id>.content.json` and `<id>.preview.html`. `export_project` exports everything and writes a combined `exports/content.json`.

**Effects and variants** (local, free): `outline` and `drop_shadow` bake into every frame; `hit_flash` and `silhouette` add variant animations (`walk-hit`, `walk-silhouette`); `palette_swap` makes a recoloured copy of an asset. They're kept on the asset and re-applied by every `normalise_frames`. `collision_shape` stores a box, feet box, circle or polygon, exported as `<id>-collision` relative to the pivot.

**Tilesets:** `generate_tileset` makes a PixelLab Wang set (two terrains, 16 tiles named by their corners, ready to autotile) or a sidescroller platform set; `import_tileset` slices an existing tile sheet; `generate_image` on a tileset adds single tiles from any provider. Tiles are normalised without re-centring, QA checks their seams, and `export_asset` writes a `tile-map` item (the tiles as one layer with a demo map) plus an autotile lookup.

**Reference images:** the style guide's `references` (files in `art/style/`) are sent with every new image to the providers that take a style image: PixelLab stills and pro characters, Ludo and OpenAI. `references` on `generate_image`, `generate_variations` and `generate_character` adds images of the subject. With PixelLab, that turns a concept or an imported sprite into a character it can animate. `styleReferences` overrides the style list for one call.

**Taking a mockup apart:** `decompose_layers` splits a mockup or concept image into RGBA layers (Replicate's qwen-image-layered), creating a `scene` asset for it; name the objects in `description` to get one per layer. `extract_objects` then cuts each object out of the layers into its own prop asset (or into candidates for an existing asset), ready to normalise and export. `human_mask` has you paint the area of a frame that `edit_image` may change.

`import_frames` brings in existing PNGs or slices a sprite sheet, so steps 5–7 work on art from anywhere. `edit_image`, `remove_background`, `quantise_palette`, `palette_extract`, `pixelate`, `animate_retime` and `preview_gif` work on any asset, and `asset_revert` puts an earlier generation back from `sources/` for free.

Long generations don't block. If a provider is still working when `timeoutSec` runs out, the job stays in the database, and `job_wait` (or `asset_collect`) picks it up later. Spend is capped per session by `budgets` in `art/atelier.json`; `usage_report` and the web app dashboard show it.

### The web app

The MCP server serves a companion app on `http://127.0.0.1`, on a stable port per game (4870–4969; the page header switches between running games). It has a dashboard (spend, caps, balance bars, jobs, ledger), an inbox, a gallery for `human_pick`, an asset page for `human_review` (playback, onion skin, click to place pivot/baseline/attachment points, approve), a mask painter for `human_mask`, a style guide page (prompt, palette, references), the history of every generation and operation, an Export preview page, and `/widgets`, which shows any of Atelier's widgets as Claude Desktop would. Claude opens it in the built-in browser when it needs you. `atelier web` runs it without the MCP server.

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
- A tileset exports `<id>-sheet`, `<id>-atlas` and `<id>-tilemap` (register `tileMapOptionsContentProcessor` as `tileMap`): `ContentManager.get('beach-tilemap').layers[0].tiles` are the tile definitions, to use with your own layer `data`. Wang sets add `<id>-autotile`, which maps a cell's four corner terrains (`"water|water|sand|sand"`, NW NE SW SE) to tile indexes.
- With a collision shape, there's a fourth item, `hero-collision` (plain JSON, relative to the sprite's origin): `ContentManager.get('hero-collision')`.

Open `<id>.preview.html` straight from disk to see every animation playing through the real packages. It loads them from the game's `node_modules`, then from `ATELIER_GAME_COMPONENTS`, then from unpkg. `node scripts/verify-preview.mjs <preview.html>` checks a preview headlessly; it needs Playwright.

## CLI

```
atelier mcp | web | env | init | status | normalise <asset> | sheet <asset> | qa <asset> | export <asset> | export-project | usage | balance [provider] [--json]   [--project <dir>]
```

## Development

```bash
npm test            # vitest: normalisation, PixelLab/Ludo/OpenAI/Replicate pipelines against fake APIs, budgets, QA, palette, objects, effects, web app, export, MCP tools
npm run typecheck
npm run build && npm run check:package   # what npm would publish is complete
npm run smoke       # install the packed package in a temp folder and use it
npm run dev -- status --project ../some-game
```

Logs go to stderr only, because stdout is the MCP transport.

## Licensing reminders

- **PixelLab:** generated assets are cleared for commercial use in shipped games, but **using PixelLab output to train other AI models is prohibited**. Never feed PixelLab sprites into a style-training step on another service, such as a trained Scenario model or a LoRA.
- Check each provider's terms before adding it. Record anything notable here.

## Provider notes

- **PixelLab** (`https://api.pixellab.ai/v2`). Characters use `/create-character-with-{4,8}-directions` and animations use `/animate-character` (v3 custom or template mode, `keep_first_frame: false`), polled through `/background-jobs/{id}`. If a job returns no images, Atelier reads `rotation_urls` and animation frames from `GET /characters/{id}`, then falls back to the character ZIP. Images use `/create-image-pixflux`, or `/generate-image-v2` with a style reference, subject references, a palette or the pro model. Characters built from a reference image use `/create-character-v3`, or `/create-character-pro` in pro mode. Rotations use `/generate-8-rotations-v3`.
- **Ludo** (`https://api.ludo.ai/api`, `Authorization: ApiKey …`, Pro/Studio plans). Images, edits, background removal, camera rotation, and sprite animation (`frame_size: -9`, so frames line up with the input), as async jobs that report `credits_charged`.
- **OpenAI** (`/v1/images/generations`, `/v1/images/edits`). `gpt-image-2.5-flare` / `-sunburst` (transparent backgrounds), synchronous, costed from token usage.
- **PixelLab tilesets:** `/create-tileset` (or `/create-tileset-sidescroller`), polled through `/background-jobs/{id}`, tiles read from `GET /tilesets/{id}`.
- **Replicate** (`https://api.replicate.com/v1`, `Authorization: Bearer …`). Predictions for `qwen/qwen-image-layered` (layers), `bria/remove-background` (matting) and `chenxwh/depth-anything-v2` (depth for normal maps), polled through `/predictions/{id}`, costed from list prices. Models are set in `providerStyle.replicate`.
- **fal** (`https://queue.fal.run`, `Authorization: Key …`). Image → 3D for `generate_model`: `fal-ai/trellis-2` (default), `fal-ai/hunyuan3d/v2`, `fal-ai/sam-3/3d-objects`, through fal's queue API, costed from list prices. Not yet run live.

Raw requests, responses and job payloads are saved under `sources/`, so any mismatch with a live API is easy to see. SPEC.md §9 lists what still has to be confirmed live.

## Licence

[MIT](LICENSE). Art you generate is covered by each provider's own terms.
