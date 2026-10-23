# Atelier — Specification

Status as of 23 Oct 2026: **Phase 0 built; not yet run against the live PixelLab API.**

This document is the hand-off for continuing development. It records what Atelier is for, the decisions already made, how Phase 0 is built, and the plan for Phase 1 onwards. For installing and configuring Atelier, see [SETUP.md](./SETUP.md).

---

## 1. Purpose

Atelier is a local MCP server for producing 2D game art with AI. It owns everything that makes the art belong to *a particular game*:

- the style guide
- asset records
- frame normalisation
- QA
- provenance
- export to the `@basementuniverse` game components

Pixel generation is delegated to hosted providers. Atelier talks to them through their REST APIs, behind one tool surface.

A companion web app (Phase 1) is served from the same process. It handles the steps that need a human: picking from a gallery, posing a skeleton, painting a mask, approving an asset, and checking usage.

### Goals

- One tool surface for Claude, whichever provider draws the pixels.
- Every asset is reproducible. The prompt, seed, provider, references and cost are recorded.
- Output drops straight into a game that uses `content-manager`, `texture-atlas`, `sprite`, `tile-map` and `animation`, with no hand-editing of JSON.
- Consistency is enforced by the project, not by prompt wording: style guide, palette lock, fixed canvas, pivot and baseline per asset.
- Human-in-the-loop is a first-class step.
- Cost is visible and capped per session (Phase 1).

### Non-goals (for now)

- Training or hosting our own image models.
- Advanced atlas packing (MaxRects etc.). The target atlas format is a uniform grid.
- A general image editor. The web app has narrow tools only: pick, pose, mask, crop, pivots.
- Multi-user or cloud hosting. Atelier is local, single user and bound to `127.0.0.1`.
- Isometric projection. The user's games are top-down 3/4 view, occasionally side view (platformers) or abstract (card or tile games).

---

## 2. Decisions so far

| Topic | Decision |
| --- | --- |
| Build vs. buy | Build a wrapper. PixelLab handles pixel art; Ludo handles painted and pre-rendered styles. OpenAI image generation is a fallback. |
| Name | Atelier. Private GitHub repo, local checkout at `~/Projects/atelier`. |
| How it runs | `atelier mcp` (via `npm link`), one server process per game project. The project defaults to cwd. |
| Credentials | One gitignored `.env` in the Atelier folder. `ATELIER_ENV_FILE` can override its location. |
| Projection | Top-down 3/4 view is the default. Side view and abstract are supported. Isometric is not a goal. |
| Direction names | Free-form strings, matching `sprite`. Conventions: 8-way compass `s sw w nw n ne e se`, 4-way `s w n e`, side-scroller `left right`, single `default`. |
| Mirroring | By default, east-facing directions are horizontal flips of the west-facing ones (`{e: w, ne: nw, se: sw}`, `{right: left}`). It can be turned off per asset. |
| Resolution | Each game's style guide sets `resolution.workingScale` and `downscaleKernel`. Providers draw at canvas × workingScale, and normalisation scales down. |
| Licensing | Output is used only as game content. PixelLab forbids using its output to train other models; this is noted in the README. |
| Persistence | Plain files in the game repo are the source of truth. Phase 0 uses JSONL for provenance; SQLite arrives in Phase 1 for jobs, the cost ledger and gallery sessions. |

---

## 3. Architecture

```
 Claude (agent)                         You (built-in browser)
      │ tool calls (stdio)                    │ picks, poses, masks (HTTP, Phase 1)
┌─────▼────────────────────────────────────────▼──────────────┐
│ Atelier: one Node process                                   │
│  MCP tools  │ companion web app (localhost)                 │
│  ───────────┴────────────────────────────────────────────── │
│  provider router │ image ops (local) │ QA + exporter        │
└───────┬──────────────────────────────────────┬──────────────┘
        │ REST                                 │ writes
  PixelLab · Ludo · OpenAI · Replicate   <game>/art/  →  game's content list
```

- **Provider adapters** sit behind one router. The router picks a provider by the style guide's `render` value and by capability, injects the style guide, and (from Phase 1) records cost.
- **REST, not the vendors' MCP servers.** One MCP server calling another cannot share budgets, provenance or file paths, and Claude would see overlapping tool sets.
- **Deterministic work runs locally and costs nothing:** normalise, mirror, slice, quantise, QA, export. It uses `sharp` plus hand-written RGBA loops where exactness matters.
- **ML steps with no good JS option** (matting, depth → normals, layer decomposition) go to Replicate or, optionally, a Python sidecar.

---

## 4. Code layout (Phase 0)

```
src/
  cli.ts                 atelier mcp | init | status | normalise | sheet | export | balance
  mcp/server.ts          MCP tool registrations (zod schemas, text + image results)
  core/
    env.ts               .env loading (process.loadEnvFile), key lookup, stderr logger
    schema.ts            zod schemas: ProjectConfig, StyleGuide, AssetRecord, AnimationSpec
    project.ts           Project class: paths, init, config/style/asset IO, frames IO, pending ops, provenance
    directions.ts        presets, provider direction mapping, default mirror map
    ops.ts               workflows: generateCharacter, animateFromPrompt, collectPending,
                         importFrames, normaliseAsset, applyMirror, assetContactSheet
  providers/
    pixellab.ts          PixelLab v2 client, job polling, response parsing, character ZIP parsing
    images.ts            find/decode images in loosely typed provider JSON
  image/
    raw.ts               RGBA decode/encode, alpha bbox, blit, flips, resize
    normalise.ts         frame normalisation + drift report
    sheet.ts             grid slicing/assembly, contact sheets
  export/
    export.ts            sheet + texture-atlas/sprite options + content list fragment
    preview.ts           standalone preview HTML using the real packages
test/                    vitest: normalise, PixelLab pipeline (mocked API), export naming, MCP tools
scripts/verify-preview.mjs   headless check of a preview page (needs Playwright)
```

Stack: Node ≥ 20.12, ESM, TypeScript (strict, NodeNext), `@modelcontextprotocol/sdk` 1.x, `zod` 4, `sharp`, `fflate`, `vitest`.

---

## 5. Game project layout

```
<game>/art/
  atelier.json                     ProjectConfig
  .gitignore                       ignores assets/*/sources/
  style/style-guide.json           StyleGuide
  style/refs/                      reference images
  assets/<id>/
    asset.json                     AssetRecord
    pending.json                   provider jobs not yet collected (absent when none)
    sources/<genId>/               request.json, response.json, job-*.json, downloaded PNGs/ZIPs — never modified
    raw/<anim>/<dir>/0001.png      frames as generated or imported
    frames/<anim>/<dir>/0001.png   normalised frames: fixed canvas, pivot, baseline
  exports/<id>/                    <id>.png, <id>.content.json, <id>.preview.html
  .atelier/provenance.jsonl        one JSON line per generation/operation
```

**Pipeline stages:**

1. `sources/` keeps provider output exactly as received.
2. `raw/` holds frames split by animation and direction, unaligned.
3. `frames/` holds frames that are normalised and ready to pack.
4. `exports/` holds the game-ready output.

Every stage is rebuilt from the one before, so nothing destructive happens to `sources/`.

---

## 6. Data model

### 6.1 `atelier.json` (ProjectConfig)

```json
{
  "version": 1,
  "name": "dungeon",
  "export": {
    "dir": "exports",
    "imageUrlPrefix": "./art/exports/",
    "processors": { "textureAtlas": "textureAtlas", "sprite": "sprite", "tileMap": "tileMap" }
  },
  "budgets": { "perSessionUsd": 5 }
}
```

- `imageUrlPrefix` is how the game requests the sheet PNG, relative to the page that loads the content list.
- `processors` holds the names the game registered in `ContentManager.initialise({ processors })`.
- `budgets` is parsed now and enforced from Phase 1.

### 6.2 `style/style-guide.json` (StyleGuide)

```json
{
  "name": "dungeon",
  "render": "pixel",
  "projection": "three-quarter",
  "promptPrefix": "16-bit fantasy, muted earth tones",
  "negative": ["text", "watermark"],
  "palette": { "file": "palette.hex", "enforce": "off" },
  "light": { "direction": "top-left" },
  "resolution": { "workingScale": 1, "downscaleKernel": "nearest" },
  "references": [],
  "providerStyle": {
    "pixellab": { "outline": "selective outline", "shading": "basic shading", "detail": "medium detail", "view": "low top-down", "colorImage": "palette.png", "forceColors": false }
  },
  "notes": ""
}
```

- `render`: `pixel | painted | prerendered-3d`.
- `projection`: `three-quarter | side | top-down | abstract`.
- `palette.enforce`: `quantise | warn | off`. Enforcement is not implemented yet (Phase 1).
- PixelLab enums are validated by zod. Add `providerStyle.ludo` and `providerStyle.openai` in Phase 1.

### 6.3 `assets/<id>/asset.json` (AssetRecord)

```json
{
  "id": "hero",
  "kind": "character",
  "description": "a blue knight with a round shield",
  "canvas": { "width": 64, "height": 64 },
  "pivot": { "x": 32, "y": 60 },
  "baselineY": 60,
  "directions": ["s", "sw", "w", "nw", "n", "ne", "e", "se"],
  "defaultDirection": "s",
  "defaultAnimation": "stand",
  "mirror": { "ne": "nw", "e": "w", "se": "sw" },
  "animations": {
    "stand": { "frames": 1, "fps": 1, "mode": "repeat" },
    "walk": { "frames": 8, "fps": 10, "mode": "repeat", "contacts": [0, 4], "action": "walking …" }
  },
  "attachmentPoints": { "hand-right": { "x": 44, "y": 40 } },
  "status": "draft",
  "provider": { "pixellab": { "characterId": "…" } },
  "history": ["gen_…", "op_…"]
}
```

- **Defaults:** `baselineY = height − max(2, round(height/16))` and `pivot = (floor(width/2), baselineY)`.
- **`mode`** uses the values of `sprite`'s `SpriteAnimationRepeatMode`: `repeat`, `play-once-and-stop` and `play-once-and-reset`.
- **`contacts`** lists the frames where a foot is planted. It is reserved for the Phase 1 walk-cycle QA.
- **`attachmentPoints`** are in canvas pixels. Export converts them to offsets from the pivot. Per-frame keyframes are Phase 1.

### 6.4 `pending.json` (PendingOp[])

```json
[{ "id": "gen_…", "kind": "animation", "provider": "pixellab", "animation": "walk",
   "jobs": [{ "jobId": "…", "direction": "south" }], "characterId": "…", "frameCount": 8, "request": { } }]
```

A pending op is written before polling starts. `asset_collect` resumes it, so a timeout never loses work. Phase 1 moves this into SQLite as a project-wide job queue, but should keep the same semantics.

### 6.5 Provenance (`.atelier/provenance.jsonl`)

Each line looks like this:

```
{ id, time, assetId?, op, provider?, endpoint?, request?, outputs?, note?, cost? }
```

The id is also appended to `asset.history`. Requests are stored with image payloads redacted.

### 6.6 Skeleton (Phase 3, designed but not built)

```json
{
  "bones": [
    { "name": "root", "parent": null, "x": 32, "y": 40, "length": 0 },
    { "name": "thigh_l", "parent": "root", "angle": 95, "length": 9 },
    { "name": "shin_l", "parent": "thigh_l", "angle": 0, "length": 9 }
  ],
  "poses": { "contact": { "thigh_l": 70, "shin_l": 10 } },
  "animations": {
    "walk": { "duration": 0.8, "tracks": {
      "thigh_l": { "stops": [{ "progress": 0, "value": 70 }, { "progress": 0.5, "value": 115 }], "interpolationFunction": "ease-in-out-sine" }
    } }
  },
  "keypointMap": { "pixellab": { "LEFT_KNEE": "shin_l@start" } }
}
```

- Each track is an `AnimationOptions<number>` from `@basementuniverse/animation` (`stops`, `interpolationFunction`), so a whole animation maps onto a `MultiAnimation` with one entry per bone. That lets the same file drive runtime cut-out animation later.
- `keypointMap` translates our joints into provider keypoint schemas. The PixelLab keypoint names must be checked against `/estimate-skeleton`.

---

## 7. Frame processing (as built)

### Normalise (`src/image/normalise.ts`)

1. **Decode and scale.** Each frame is decoded to RGBA. If `workingScale ≠ 1`, it is resized by `1/workingScale` with the style guide's kernel.
2. **Find the content.** The alpha bounding box of each frame is computed, counting pixels with alpha > 8.
3. **Work out the shift.**
   - `align: 'set'` (the default) uses **one shared offset** for the whole animation/direction. It moves the median content centre-x to `pivot.x` and the median lowest opaque row to `baselineY`. This keeps the bob and sway the provider drew, which is right for cycles.
   - `align: 'frame'` aligns each frame individually, which is right for loose, unrelated frames.
4. **Paste.** Each frame is blitted onto a transparent canvas of the asset's size.
5. **Report.**
   - Per frame: `offset`, `driftX` (content centre − pivot.x), `driftY` (lowest row − baseline, negative means floating), content size, clipped pixels and flags. A frame is flagged when |driftY| > `tolerance` (default 1), when content is clipped, when it is larger than the canvas, or when it is empty.
   - Per set: `wobbleX` and `bounceY` (the range of each across the frames).
6. **Mirror.** Mirror targets are skipped during normalisation and produced afterwards by `flipAroundColumn(img, pivot.x)`, a mirror about the pivot column. At the `raw` stage a plain full-canvas flop is used instead.

### Contact sheet (`src/image/sheet.ts`)

- The sheet has one row per animation × direction. Single-frame animations are packed into one row, captioned by direction.
- Frames are drawn at a nearest-neighbour integer scale over a checkerboard, with the pivot shown as a blue cross and the baseline as a red line.
- MCP tools return it as an `image` content block, so Claude can review its own work.

---

## 8. Export (as built, checked against the package sources)

### What gets written

| Package | Output | Notes from the source |
| --- | --- | --- |
| `texture-atlas` | `TextureAtlasOptions`, `relative: true`. One cell is the asset canvas, there is one row per animation × direction (rows in the order of `asset.animations`, then `asset.directions`), and `repeat = frameCount` with `repeatNameFormat: '{name}-{n}'` | Grid only. The processor names regions `<atlasName>_<region>`. Repeats are 1-based. There is an undocumented `cellMargin` option, which is not used. |
| `content-manager` | A content list fragment: `image` → `json` atlas (`textureAtlas` processor, arg = sheet name) → `json` sprite (`sprite` processor) | Processors run item by item **in list order**, so the atlas must come before the sprite. |
| `sprite` | `SpriteOptionsData`: `size`, `origin` = pivot, `directions`, `defaultDirection`, `defaultAnimation`, `animations[anim][dir] = { name, frameCount, frameRate, mode, imageNames }`, `attachmentPoints` | There is no flip support, so mirrored directions are baked into the sheet. `isSpriteOptionsData` validates the shape. Missing directions fall back to `'*'` or the first available. |
| `tile-map` | Phase 2: `TileDefinition[]` with `name`, `imageName` and custom fields | The processor swaps `imageName` for `image`. Custom fields feed `getLayerRectangles`. |
| `animation` | Phase 3/4: skeleton tracks | — |

### Names

| Item | Pattern |
| --- | --- |
| Sheet | `<id>-sheet` |
| Atlas | `<id>-atlas` |
| Sprite | `<id>-sprite` |
| Frame | `<id>-atlas_<anim>_<dir>-<n>` |
| Single-frame region | `<id>-atlas_<anim>_<dir>` |

### Preview

`exports/<id>/<id>.preview.html` loads the same content list (with the image path made local) through the real packages, and plays every animation × direction with scale, pivot/baseline and play controls. Scripts are looked up in this order:

1. the game's `node_modules/@basementuniverse/*/build/index.js`
2. `$ATELIER_GAME_COMPONENTS/<pkg>/build/index.js`
3. unpkg

It sets `window.__atelierPreview = { ok, sprites, error }` for headless checks.

**Verified:** a dummy 8-direction, 2-animation asset exported this way loads and plays in headless Chromium with the published `content-manager`, `texture-atlas` and `sprite` packages (16 sprites, no console errors).

---

## 9. Providers

### 9.1 PixelLab — implemented, unverified against the live API

- **Base URL:** `https://api.pixellab.ai/v2`, with `Authorization: Bearer <PIXELLAB_API_KEY>`.
- **Images:** sent as `{ "type": "base64", "base64": "…", "format": "png" }`. Sizes are `{ width, height }`.
- **Enums:**
  - `view`: `side | low top-down | high top-down`
  - `outline`: `single color black outline | single color outline | selective outline | lineless`
  - `shading`: `flat | basic | medium | detailed | highly detailed` (each followed by "shading")
  - `detail`: `low detail | medium detail | highly detailed`
  - Directions are `south, south-west, west, north-west, north, north-east, east, south-east`.

**Endpoints used:**

| Endpoint | Used for |
| --- | --- |
| `POST /create-character-with-{4,8}-directions` | `{ description, image_size, async_mode: true, outline?, shading?, detail?, view?, seed?, template_id?, color_image?, force_colors? }`. Atelier picks 4 or 8 by whether any non-mirrored direction is diagonal. |
| `POST /animate-character` | `{ character_id, mode: 'v3' \| 'template', action_description?, template_animation_id?, frame_count? (v3: even, 4–16), directions?, animation_name?, async_mode: true, seed? }`. Each direction becomes a separate background job. |
| `GET /background-jobs/{id}` | Polled every 4 s. The status is matched loosely (`completed`/`failed`/other), and the payload is read from `last_response` (falling back to `result` or `response`). |
| `GET /characters/{id}/zip` | Fallback when a job result has no direction-keyed images. Retries on 423. The ZIP layout is parsed heuristically; the listing is saved to `sources/<genId>/zip-listing.json`. |
| `GET /balance` | `usage_balance`. |

**Behaviour:**

- v3 animations return the reference frame plus `frame_count` frames. Atelier drops the first frame when it receives exactly `frame_count + 1`, unless `keepFirstFrame` is set.
- Job ids are found under `background_job_id`, `job_id`, `background_job_ids[]`, `job_ids[]` or `jobs[].{id|job_id|background_job_id}`, and paired with `directions[]` by index.

**Not used yet:**

- `/create-character-v3`, `/create-character-pro`
- `/create-image-pixflux`, `/generate-image-v2`
- `/animate-with-skeleton(-v3)`, `/estimate-skeleton`
- `/create-1-direction-object`, `/create-8-direction-object`
- tilesets, `/image-to-pixelart`, `/interpolation-v2`

**Known unknowns** (resolve on the first live run, by reading `sources/*/response.json` and `job-*.json`):

1. The exact create and animate response shapes, and the job payload shape.
2. Whether rotations come back keyed by direction or need the ZIP.
3. The ZIP folder layout.
4. Whether `animation_name` is accepted on `/animate-character`.
5. Credit cost per call: read `/balance` before and after, and start writing `cost` into provenance.

The full OpenAPI spec is at `https://api.pixellab.ai/v2/openapi.json`, but its `components` section was not readable from the build environment.

**Prompting notes** from a community CLI's experiments:

- Describe concrete pose beats (anticipation, strike, follow-through, recovery).
- Use 12–16 frames for attacks.
- Avoid "slash", "impact" and "energy" if no VFX are wanted.
- Write explicit "no …" clauses.

### 9.2 Ludo.ai — Phase 1

- **REST base URL:** `https://api.ludo.ai/api/`. Ludo also has an MCP server at `https://mcp.ludo.ai/mcp`, which Atelier will not use directly.
- **Auth:** the docs page says `Authorization: ApiKey <LUDO_API_KEY>`, but the launch blog says `Authentication: ApiKey …`. Try `Authorization` first.
- **Keys:** created in the app under **API Settings** (`/account/api`). API and MCP usage always consumes credits and needs a plan with API access.
- **Capabilities to wrap:**
  - image generation (sprite, icon, background, UI, texture; `generateWithStyle` with a style image)
  - background removal
  - pose generation
  - animate sprite (prompt; 4–64 frames)
  - keyframe animation (up to 3 keyframes)
  - motion transfer (preset or video)
  - spritesheet editing
- **Endpoint details:** Ludo documents its API at `https://ludo.ai/api-mcp-integration`, and `GET /api/docs/search?query=…` / `GET /api/docs?doc=…` search it programmatically. Use these to fetch exact request shapes at the start of Phase 1.

### 9.3 OpenAI — Phase 1 (fallback provider)

- **API:** Images API (`/v1/images/generations`, `/v1/images/edits`) with `OPENAI_API_KEY`.
- **Model:** check the current image model at the start of Phase 1 (it was `gpt-image-1` at launch).
- **Organisation verification is required** for the GPT image models, and access can take ~30–45 min to appear after verifying.
- **Cost:** approximately $0.02 (low), $0.07 (medium) or $0.19 (high) per square image at the original pricing.
- **Role:** painted or concept images, quick props, and edits with masks. Transparent backgrounds are supported via `background: "transparent"` (verify).
- **Not included:** ChatGPT Plus does not include API access. The API is pay-as-you-go.

### 9.4 Replicate — Phase 2

Used for `qwen/qwen-image-layered` (mockup → 2–8 RGBA layers) and matting models, with `REPLICATE_API_TOKEN`.

---

## 10. MCP tools

### Implemented (Phase 0)

| Tool | Notes |
| --- | --- |
| `project_init` | Creates `art/`, safe to re-run. Args: `name`, `render`, `projection`. |
| `project_status` | Config, style summary, assets, pending count, which keys are set, env file path, direction presets. |
| `style_guide_get` / `style_guide_update` | The update is a deep merge (`null` deletes a key; arrays are replaced) and is validated. |
| `asset_create` / `asset_get` / `asset_list` / `asset_update` / `asset_history` | `asset_get` includes raw and normalised frame counts and pending ops. |
| `generate_character` | PixelLab character in the asset's directions, written to `raw/<animation='stand'>`. Waits up to `timeoutSec` (default 120). Returns a contact sheet. |
| `animate_from_prompt` | PixelLab v3 (`action`, `frames`) or a template (`template`). Generates only non-mirrored directions. Default wait 180 s. |
| `asset_collect` | Resumes pending jobs. |
| `usage_balance` | PixelLab `/balance`. |
| `import_frames` | PNG files, or a sheet sliced by `columns`/`rows` or `cellWidth`/`cellHeight` (empty cells skipped). |
| `normalise_frames` | raw → frames, with a drift report and a contact sheet. |
| `contact_sheet` | `raw` or `frames` stage. |
| `export_asset` | Sheet, content fragment and preview. |

**Conventions:**

- Tools return text (plus an image where useful) and set `isError: true` with a readable message instead of throwing.
- Generation tools wait with a timeout and leave pending ops, rather than returning job ids for Claude to poll. Phase 1 may add explicit `job_*` tools on top of SQLite.

### Planned

| Phase | Tools |
| --- | --- |
| 1 | `generate_image`, `generate_variations`, `generate_rotation`, `edit_image`, `animate_from_keyframes`, `animate_transfer_motion`, `animate_retime`, `remove_background`, `quantise_palette`, `pixelate`, `qa_walk_cycle`, `qa_report`, `preview_gif`, `export_project`, `human_pick`, `human_review`, `usage_report`, `job_status` / `job_wait` / `job_cancel`, `asset_revert`, `palette_extract`, `style_guide_derive` |
| 2 | `decompose_layers`, `extract_objects`, `slice_grid` (standalone), `outline`, `drop_shadow`, `palette_swap`, `hit_flash`, `silhouette`, `collision_shape`, `generate_tileset`, `human_mask`, tile-map export |
| 3 | `skeleton_create`, `skeleton_estimate`, `skeleton_animate`, `skeleton_render_guides`, `animate_from_skeleton`, `human_pose` |
| 4 | runtime skeleton export (`animation` package), `normal_map`, 2D → 3D proxy rotation |

---

## 11. Companion web app (Phase 1)

- **Serving:** the MCP process serves it on `http://127.0.0.1:<port>`, using the same `Project` and (new) SQLite database.
- **Human-step protocol:**
  1. A `human_*` tool writes a request row (`pending`) and returns its URL.
  2. Claude opens the URL in the built-in browser.
  3. You submit, and the app posts the result and marks the row `done`.
  4. The tool resolves. On timeout it returns `pending` plus the URL; a later `job_wait` collects the result.
- **Inbox:** a page listing open requests.
- **Pages:**

| Page | Purpose |
| --- | --- |
| Dashboard | Credits, spend, jobs |
| Inbox | Open human requests |
| Gallery | Pick candidates, with notes |
| Asset | Frames grid, playback, onion skin, drag pivot/baseline/attachment points, approve |
| Style guide | Palette, references, prompt prefix |
| Atlas preview | Reuses `preview.ts` |
| History | Provenance |
| Mask painter | Phase 2 |
| Skeleton editor | Phase 3 |

- **Stack:** Hono or Fastify on the server; Vite + Preact on the client; plain canvas for the editors. The previews import the real `@basementuniverse` packages.

---

## 12. Phases

| Phase | Scope | Gate | Status |
| --- | --- | --- | --- |
| 0 | Scaffold, project/style/asset model, PixelLab characters + animations, import, normalise, mirror, contact sheets, export + preview | A PixelLab walk cycle plays in a real game through `content-manager` + `sprite` | **Built.** Tested offline with a mocked API and real-package preview. Awaiting the live PixelLab run. |
| 1 | Ludo + OpenAI adapters, routing by `render`, SQLite job queue, budgets + cost ledger, `usage_report`, `quantise_palette`, `qa_walk_cycle`, web app (Dashboard, Inbox, Gallery, Asset), `human_pick` / `human_review` | One pixel and one painted character exported without hand-editing | Not started |
| 2 | Background removal, layer decomposition, object extraction, mask painter, deterministic variants, collision shapes, tilesets + tile-map export | Mockup → separated, exported props | Not started |
| 3 | Skeleton format + editor, templates (`walk-8`, `run-6`, `idle`), `animate_from_skeleton`, `animate_from_keyframes`, skeleton overlay in QA | Two different characters share one walk animation and both pass QA | Not started |
| 4 | Runtime cut-out skeletal animation via `@basementuniverse/animation`, normal maps, 2D → 3D proxy rotation | — | Not started |

### Suggested order for Phase 1

1. **Live PixelLab shakedown.** Run the Phase 0 flow with a real key, fix response parsing from the saved `sources/`, record costs, and add a fixture test built from a real (redacted) response.
2. **Provider interface.** Extract `Provider` (`generateImage`, `generateCharacter`, `animate`, `removeBackground`, `balance`, `capabilities`) and move PixelLab behind it. Add routing by `style.render` and capability, with an optional `provider` argument on every generation tool.
3. **SQLite** (`better-sqlite3` or `node:sqlite`) for jobs, the cost ledger and human requests. Migrate `pending.json` reads. Enforce `budgets.perSessionUsd`.
4. **Ludo adapter.** Fetch the exact shapes via its docs endpoints. Start with image generation, background removal, animate and keyframes.
5. **OpenAI adapter:** generate and edit.
6. **QA:** `qa_walk_cycle` (contact-frame foot height using `contacts`, loop seam diff last → first, silhouette-area wobble), `quantise_palette`, and `preview_gif`.
7. **Web app** and the `human_pick` / `human_review` tools.

---

## 13. Engineering conventions

- **stdout is the MCP transport.** Log only through `log()` (stderr). Never use `console.log` in server code paths. `.env` is loaded with `process.loadEnvFile`, which prints nothing.
- **Never mutate `sources/`.** Every operation writes a new stage and a provenance entry.
- **All persisted JSON goes through the zod schemas** in `core/schema.ts`. Use `.prefault({})` for nested objects with defaults (zod 4).
- **Provider responses are untrusted and loosely shaped.** Parse defensively, save them raw, and keep parsing helpers pure so they can be tested.
- **Tests run without network.** Providers get an injectable `fetch`. `test/pixellab.test.ts` has a fake PixelLab server whose jobs finish on the second poll; copy that pattern for every new provider.
- **Pixel exactness matters.** Use the RGBA helpers in `image/raw.ts` (blit, flips, bbox) rather than `sharp` compositing when offsets can be negative or exact placement matters.
- **Paths:** tool inputs are relative to the game project root, and output messages use `project.rel()`.
- **TypeScript 7** (`tsc` 7.0.2) builds the project. If tooling misbehaves, pinning `typescript@5` is fine.

---

## 14. Open questions

- PixelLab response shapes and credit costs (see 9.1).
- Ludo auth header spelling, exact endpoint shapes, and which plan includes API access.
- OpenAI: the current image model name and whether transparent backgrounds work for sprites.
- Whether the web app should run inside the MCP process (simplest) or as a separate long-lived process. Separate survives MCP restarts, but adds a port and lifecycle to manage.
- Palette enforcement for painted styles (quantise or warn only).

## 15. References

- Original spec (shared doc): https://claude.ai/artifact/6qJejHcwDFqBZ71FijesSx
- PixelLab API: https://api.pixellab.ai/v2/docs · https://api.pixellab.ai/v2/llms.txt
- PixelLab community CLI map (field names): https://github.com/aviorstudio/pixellab-cli/blob/main/docs/api-v2-cli-map.md
- Ludo API & MCP: https://ludo.ai/docs/api-mcp · https://ludo.ai/api-mcp-integration
- OpenAI image model announcement: https://community.openai.com/t/new-gpt-image-model-in-the-api/1239462
- Qwen-Image-Layered: https://replicate.com/qwen/qwen-image-layered
- Game components: `~/Projects/game-components` (`animation`, `content-manager`, `sprite`, `texture-atlas`, `tile-map`)
