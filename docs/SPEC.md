# Atelier — Specification

> **This is Atelier's design record, kept for people (and Claude) working on it.** It was written as the project was built, in numbered phases, by its author and Claude. It names the games Atelier was first used on (such as the Recycling Centre), and says what was seen when providers were run live. [ARCHITECTURE.md](ARCHITECTURE.md) is the short version; [the guide](guide/README.md) is for using Atelier. "The user" is Atelier's author, and paths like `.local/` are notes that aren't in the repo.


Status as of 17 Nov 2026: **Phases 0–4 complete, including their gates. Phases 5–9 built** (§12), with their gates still to run live. The first four providers have now run live (fal, added in Phase 7, hasn't yet), Replicate's three models included. Exports have been played in a real webpack game: a pixel and a painted character, a cut-out character moved by `MultiAnimation`, and a tavern taken apart from one mockup and rebuilt from its background plate and props. The Phase 1 leftovers `pixelate`, `asset_revert`, `style_guide_derive` and the Style guide and History pages are built too. Phase 4 has the cut-out export, `normal_map` (a free bevel, or measured depth) and 2D → 3D proxy rotation on Ludo's Directional Sprites, which is built but not the default (§9.2).

**Phase 5, built 14 Nov 2026:** the task queue. You write tasks in the web app (Queue and Task pages, New task on an asset, Request changes with nobody waiting), and Claude works through them later with the `task_*` tools and the `complete-queued-tasks` prompt, within a run budget, per-task caps and per-day caps. §6.7 has the format, §12 the details. 360 offline tests.

**Phase 6, built 15 Nov 2026:** visual tasks. Pins, boxes, arrows, a mask and a paint-over drawn on frames in the asset viewer and carried by a task; `edit_image { paintover }`; joints and motions edited from the Asset page (the keyframe strip) with their redraws queued; a New asset brief; before/after review (slider, onion skin, side by side) with QA, Reopen with markup and Reject, which reverts to the baseline; `human_annotate` and `annotate_frames`. 371 offline tests; the pages checked in a browser.

**Reference images, built 15 Nov 2026:** references as assets of kind `reference` (art direction, never exported); `reference_create`, `reference_extract` (boxes, a mask or a task's marks, with an optional paid clean-up), `reference_generate` (variations, a turnaround, poses or anything else, as separate images or one sheet cut into figures) and `reference_list`; `ref:<asset>[/<label>]` wherever a tool takes references; standing `references` on an asset; `extract_objects { into: 'references' }`; a `reference` task kind; and in the web app a References section, New reference, **Cut out** from boxes or a mask, the Images and Drawn from cards, and references picked in New asset. 382 offline tests; the pages checked in a browser. §12 "Reference images" has the details.

**Phase 7, built 16 Nov 2026:** 3D models and views, with the core Phases 8–9 also need: the game's camera as numbers (`style.view`, a yaw per direction, the `compass-16` and `yaw-32` presets, §6.6's projection now a call into `core/view.ts`); one deterministic software renderer shared by Node and the web app (`web/render/`); GLB reading and writing; a fal adapter. On top of it: `generate_model` (fal or Ludo), `model_fit_view`, `render_model`, `generate_rotation { method: 'model' }` (`direct`, `pixel`, `redraw`), `normal_map { method: 'model' }`, `human_model`, and the Model page with its box editor. 427 offline tests; the page checked in a browser on a real (Ludo) car model, which fitted back to its view to the degree and rendered 32 directions. fal hasn't been called live, and step 1's spike (which output route keeps a painted look) and the gate are still to run. §12 "Phase 7" has the details.

**Phase 8, built 17 Nov 2026:** 3D motions. The motion format (VRM humanoid rotations) in a game's `art/motions/` and a library shared by every game; importers for BVH, FBX (three.js's loader in Node), GLB/glTF, VRMA, SMPL/SMPL-H and Meshy's library (fal), through one retargeter that handles A-poses, other axes and units; Phase 3's skeleton motions converted to 3D; editing; a 3D body per character (from its rest poses, or SAM 3D Body); projection to PixelLab's 18 keypoints with draw order, through the game's camera at any yaw; `motion` on `animate_from_skeleton`, `skeleton_render_guides`, `export_cutout` (with a per-part depth track) and `animate_transfer_motion` (a mannequin video per direction); and the Motions page. 453 offline tests; real Unity humanoid FBX clips imported and checked by eye; the Motions page checked in a browser. Meshy, SAM 3D Body and Ludo's acceptance of a mannequin video haven't been tried live, and the gate is still to run. §12 "Phase 8" has the details.

**Phase 9, built 17 Nov 2026:** animated 3D characters. `rig_model` rigs an asset's model through Ludo (its humanoid template with Mixamo names, or its general rig for any body; 1 credit) or Meshy on fal (humanoids, about $0.20); skinned GLBs are read and posed by linear blend skinning in the shared renderer (`web/render/skin.js`); library motions play on the rig by the importers' rest alignment run backwards, matching Phase 8's forward kinematics to 1e-5; `model_clip` adds Ludo's presets and prompted motions as clips, which is how quadrupeds and other bodies move; `animate_from_model` renders a motion or clip per direction (`direct`, `pixel`, with per-frame normals), or hands it on as the character's own video to Ludo or as keypoints to PixelLab (the body measured from the rig). 468 offline tests; the Model page's Rig card checked in a browser. None of the providers' rigging or clip endpoints has been called live, and the gate is still to run. §12 "Phase 9" has the details.

**Phase 10, built 17 Nov 2026:** MCP Apps. One widget document (`ui://atelier/widget-<hash>.html`, linked from the web client's own modules when served) gives `contact_sheet`, `normalise_frames`, `preview_gif` and `qa_report` a frame viewer, `generate_variations` and `human_pick` a candidate picker, `human_review` a review card, `extract_objects { dryRun }` an object picker, `task_list` a queue plan, `usage_report` and `usage_balance` meters, and `export_asset` an export preview through the real packages. Seven app-only `ui_*` tools feed them. Picks and reviews made in a widget reach Claude as a message, with no `job_wait`; clients that don't declare MCP Apps get the URL and text as before. A widget preview page (`/widgets`) is a minimal host for trying them in any browser. The Phase 1 leftovers are done too: the web app's Export preview page (the "Atlas preview") and per-frame attachment points (`attachment_keyframes`, which can follow a skeleton joint); exports also hand each frame's normal map to `sprite` as a layer. 483 offline tests; every widget checked in a browser through the preview host. Claude Desktop itself hasn't rendered them yet: that's step 1 of the QA round. §12 "Phase 10" has the details.

**QA round, 22 Nov 2026:** fixes and tools from remaking the Recycling Centre's walking and carrying characters (§12 "QA round: characters"): the rig's own front, Ludo told the guide's length, motions measured in typical steps with whole-cycle loops, masked edits put back on their frame, proportions and hands checks against the stand, multi-view models and a flat-model check, model history and revert, texture recolouring, shared models, and smaller tool results.

**Phases 0–17 are built.** What's left of them is live: the gates of Phases 5–13, the providers not yet called (fal, Meshy, SAM 3D Body, Ludo's rigging and clips), and the open questions in §14.

**Phase 11, built 24 Nov 2026:** the quick fixes left from round 2 of the 22 Nov QA round, and two from the review. Ludo's valid durations per model, checked before anything is sent, with `fitDuration` playing a short guide slowed to one (hydra takes 3–5 s); QA retries that add a proportion clause (and "seen from behind" for back views) and redraw loops that jump at their seam (`qa.maxSeam`) in the same call; contacts from the motion, both on the video path and in `qa_walk_cycle`; a server version that follows the tool schemas, and `tools/list_changed` once a client connects; front and back views checked for one arm held out; a camera per kind of asset (`style.views`, and `asset.view`); `model_fit_view` searching the whole turn when a hand-set front's ±30° overlaps under half, and saying when a fitted pitch is far from the asset's camera; and the logo. 517 offline tests; the pages checked in a browser. §12 "Phase 11" has the details.

**Phase 12, built 25 Nov 2026:** the workflow spine. The web client split into `web/pages/` and `web/components/` (a test renders every route); asset stages worked out from disk (`src/core/stage.ts`), with `qa_report`'s last result kept on the asset; next steps as pure rules (`src/core/nextsteps.ts`), served as `next_steps`, inside `project_status` and at `GET /api/next`; seven recipes (`src/core/recipes/`), each an MCP prompt and a web app button, run on the server (free ones at once, paid ones under a `perDayUsd` cap, waiting at picks and reviews in `recipe_runs`) or queued as `recipe` tasks when they need judgement; the playbook (`docs/playbook.md`, the resource `atelier://playbook`); the web app rebuilt as Home, Direction, Production, Studios, Work, Ship and Settings, the Asset page in tabs, effects with on/off switches and previews, Fix this beside QA issues, and browser notifications. 533 offline tests; every page checked in a browser. §12 "Phase 12" has the details.

**Phase 13, built 25 Nov 2026:** Character Studio. Character kits (kind `kit`: bodies, a bare head, slots, parts, rules, tints); head anchors per body frame from the rig, refined by matching the stand's head; the head lock in `normalise_frames`; parts cut against the bare head with a skirt, z per direction, clipping and under-hat swaps; `kit_part_add` (masked edits on the head) and its recipe; `pose_still` (the stand warped along the rig into a motion's pose); `kit_sweep`; the Studio page (`#/studio/<kit>`); the kit export with tint layers and `KitSprite`. 541 offline tests; tried on a copy of the Recycling Centre's art, and the Studio checked in a browser on it. §12 "Phase 13" has the details.

**Phase 14, built 25 Nov 2026:** the model pipeline, version 2. `direction_audit` (the yaw and pitch each still was really drawn at, kept as `asset.drawnAt`, with rename and keep-as-reference, and a next step for a still drawn as another direction); `reference_generate { mode: 'model-sheet' }` with its checks; `generate_model { candidates }`, a tournament scored against every still (`model_score`), with Tripo and Ludo's `rig: true` as entrants; Blender as a render engine (`render.engine`, `scripts/blender-render.py`), on the built-in renderer's pixels; the model's own shadow (`drop_shadow { shape: 'model' }`) from either engine; `perImage` redraws, Qwen-Image-Edit on Replicate and PixelLab's `/image-to-pixelart`; the fit seeded from SAM 3D's pose; and on the Model page the report card, the drawn angles on the ring, handles on the fit and texture painting. 554 offline tests; the car audited, scored and rendered by both engines on a copy of the Recycling Centre's art, and the Model page checked in a browser on it. §12 "Phase 14" has the details.

**Phase 21, built 27 Nov 2026:** provider endpoints not yet used, each tried live first. PixelLab: `generate_character { styleFrom }` (another character as `style_character_id`, every direction guided by its own) and `generate_image` / `generate_variations { styleFrom }` (`/generate-with-style-v2`, its style pictures framed at the canvas's size so the candidates come back at it: 36 barrels at 40 px for 15 generations). Ludo: `animate_edit` (a sheet it drew in the last 7 days re-prompted, outpainted, its loop fixed, improved, cut again for free, or turned to another view), `upscale_image` (a still at up to 4×, then the larger picture behind it), `animate_from_model { output: 'ludo' }` (Ludo renders the rig playing a preset or clip in a Directional Sprites style), and its renamed models (`ignis`, `ignis-pixel` for the legacy `forge`, `forge-pixel`). Tried and not built: PixelLab's object endpoints (style-v2 does the same job, fitted), Directional Sprites from pixel art (a small sprite models as a flat card), Meshy and Tripo directly (fal and Ludo cover what's needed). 635 offline tests; 60 PixelLab generations and 27 Ludo credits live. §12 "Phase 21" has the details.

**Phase 20, built 27 Nov 2026:** widgets, round two. `human_mask`, `human_pose` and `human_annotate` answered in the conversation (the mask painter, skeleton editor and a markup editor, moved into `web/ui/` and shared with the web app's request pages), `annotate_frames`' marks as a `look` widget, a Full screen link on every widget where the host offers it, and elicitation for small confirmations where the client supports it: a run's budget at `task_list`, and the seam and typical-body refusals of the paid animation tools asked as "go ahead anyway?" (`NeedsConfirmation`), with nothing depending on either. 616 offline tests; every new widget, full screen and the web app's request pages checked in a browser through `/widgets`. §12 "Phase 20" has the details.

**Phase 19, built 27 Nov 2026:** finishing, cut-outs and export. `collision_shape { animation }`: an animation's own shape, per direction (flips mirrored about the pivot) and on chosen frames, in the same `<id>-collision` item under `animations`; variants of chosen frames (`hit_flash { frames }`, with `<id>-variant-frames` saying which source frame each holds); cut-outs with named points (`getAttachmentPoint`), held items as parts on a bone, and each part's normals (`drawNormals`, turned with the part); `model_hold`, another model on a rigged model's bone, rendered by `animate_from_model` as a layer of its own with what the body hides taken out (`<id>-layers`). 607 offline tests; the Finishing tab, the export preview's per-animation shapes and a cut-out holding a sword checked in a browser. §12 "Phase 19" has the details.

**Phase 18, built 27 Nov 2026:** motion and animation. `motion_blend` (a transition motion, landing on the next loop's closest phase); `motion_from_video` (SAM 3D Body on each of ffmpeg's frames, the joints built into a motion); `motion_export` (VRMA out); `motion_catalogue` and the Motions page's Meshy picker (a snapshot of its 677 humanoid clips); orbiting the mannequin by dragging; `model_clip_pick` and the Rig card's candidates; loops that skip part of a stride flagged by `motion_get`, `motion_list` and the paid seam gate; PixelLab's `/interpolation-v2` for `animate_from_keyframes`; `generate_pose` (Ludo's `/assets/sprite/pose`); and quadruped skeletons for the 2D route (`skeleton_create { body: 'quadruped' }`, PixelLab's custom rig with dog depth). 599 offline tests; the Motions page, the Rig card's candidates and the quadruped in the skeleton editor checked in a browser. None of the new provider calls has run live. §12 "Phase 18" has the details.

**Phase 17, built 26 Nov 2026:** tiles and scenes. Chained tilesets (`generate_tileset { chainFrom }`: the shared terrain's pure tile and PixelLab base tile id); `generate_tiles_pro` (PixelLab's `/create-tiles-pro`: hexes, octagons, oblique tiles, roads, terrain sets and building kits, with each tile's mask); `tile_from_model` (a module rendered into tiles at the tileset's camera); the Tiles tab, a tile picker that paints fields across tiles; props cut from a mockup keep their `placement`, and the scene exports as a layout item (`scene_layout`); `extract_objects { matte }`; the object picker on a scene's Overview tab; `scene_blockout` (SAM 3D with a mask per prop). 582 offline tests; the Tiles tab and the scene card checked in a browser. §12 "Phase 17" has the details.

**Phase 16, built 26 Nov 2026:** direction memory and templates. Standing direction notes on the style guide (for every asset, or some kinds) and on assets, which `buildPrompt` adds to every prompt ("Always: …") and `task_get` and the assistant show; edited on the Overview tab and the Direction section, and by `direction_note`. Accepting a task offers to keep its fix as a note. Task templates in `art/templates/<id>.json`, picked in New task, New asset and a recipe's form, saved from them, and taken by `task_create { template }` and recipes. 573 offline tests; the pages checked in a browser. §12 "Phase 16" has the details.

**Phase 15, built 26 Nov 2026:** the assistant. **Ask Claude**, a panel beside every page of the web app, on the Anthropic Messages API (`src/core/assistant.ts`, `src/web/assistant.ts`) with Atelier's own tools in-process: it knows the page, the asset, the viewer's frame, the marks drawn and the next steps; free tools run at once, and a paid call stops at `runOp`'s new spend gate until the user approves its estimate in the panel; its own API use is in the ledger as `anthropic`, under `assistant.perDayUsd`. `qa_review` (an art review by eye, the findings kept on the asset with Fix this beside each); `atelier work`, Run the queue now and a daily schedule (headless Claude Code, with only Atelier's tools). 565 offline tests, the panel tested against a fake Messages API and checked in a browser with a scripted fake. Not yet run live on the API. §12 "Phase 15" has the details.

**Planned, 24 Nov 2026:** after a review against the Recycling Centre (§12 "The plan after Phase 10"), Phase 11 (built), then Phase 12 (the workflow spine: asset stages, next steps, recipes, and the web app rebuilt round them), Phase 13 (Character Studio: kits, anchors from the rig, head lock), Phase 14 (model pipeline, version 2: direction audit, model sheets, a tournament scored against every still, Blender renders) and Phase 15 (the assistant). Phases 16–21 are a backlog of every idea noted while building Phases 1–10 that isn't built yet.

This document is the hand-off for continuing development. It records what Atelier is for, the decisions already made, how Phases 0–21 are built and what's still to check live. For installing and configuring Atelier, see [SETUP.md](./SETUP.md); for using it, see [the guide](./guide/README.md).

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

A companion web app is served from the same process. It handles the steps that need a human: picking from a gallery, approving an asset, dragging pivots, painting masks, placing a skeleton's joints and checking usage.

### Goals

- One tool surface for Claude, whichever provider draws the pixels.
- Every asset is reproducible. The prompt, seed, provider, references and cost are recorded.
- Output drops straight into a game that uses `content-manager`, `texture-atlas`, `sprite`, `tile-map` and `animation`, with no hand-editing of JSON.
- Consistency is enforced by the project, not by prompt wording: style guide, palette lock, fixed canvas, pivot and baseline per asset.
- Human-in-the-loop is a first-class step.
- Cost is visible and capped per session.

### Non-goals (for now)

- Training or hosting our own image models.
- Advanced atlas packing (MaxRects etc.). Frame sheets are a uniform grid; cut-out parts, which differ in size, use simple rows and `texture-atlas`'s absolute mode.
- A general image editor. The web app has narrow tools only: pick, pose, mask, crop, pivots.
- Multi-user or cloud hosting. Atelier is local, single user and bound to `127.0.0.1`.
- Isometric projection. The user's games are top-down 3/4 view, occasionally side view (platformers) or abstract (card or tile games).
- A 3D modelling tool. Phases 7–9 use 3D models and motions as stand-ins for drawing: the web app generates, fits, checks and renders them, and places simple boxes; real modelling stays in Blender.

---

## 2. Decisions so far

| Topic | Decision |
| --- | --- |
| Build vs. buy | Build a wrapper. PixelLab handles pixel art; Ludo handles painted and pre-rendered styles. OpenAI image generation is a fallback. |
| Name | Atelier, published as `@basementuniverse/atelier`. |
| How it runs | `atelier mcp` (via `npm link`), one server process per game project. The project defaults to cwd. |
| Credentials | One `.env` in the user's config folder (`~/.config/atelier`; `atelier env` creates it), else a checkout's own. Never in an installed package or a game. `ATELIER_ENV_FILE` can override its location. |
| Projection | Top-down 3/4 view is the default. Side view and abstract are supported. Isometric is not a goal. |
| Direction names | Free-form strings, matching `sprite`. Conventions: 8-way compass `s sw w nw n ne e se`, 4-way `s w n e`, side-scroller `left right`, single `default`. |
| Mirroring | By default, east-facing directions are horizontal flips of the west-facing ones (`{e: w, ne: nw, se: sw}`, `{right: left}`), which saves credits but swaps anything held or worn on one side. `atelier.json` `defaults.mirror` (`flip` \| `generate`) sets the default for new assets; `asset_set_mirror` changes one asset. A symmetry check warns when a character that flips looks one-sided (§7). |
| Resolution | Each game's style guide sets `resolution.workingScale` and `downscaleKernel`. Providers draw at canvas × workingScale, and normalisation scales down. |
| Licensing | Output is used only as game content. PixelLab forbids using its output to train other models; this is noted in the README. |
| Persistence | Plain files in the game repo are the source of truth. Provenance is JSONL (checked in). Jobs, the cost ledger, sessions and human requests are in SQLite (`art/.atelier/atelier.db`, gitignored), through `node:sqlite`, so there's no native build. |
| Routing | `style.render` picks the provider: pixel → PixelLab, Ludo, OpenAI, Replicate; painted / prerendered-3d → Ludo, OpenAI, PixelLab, Replicate. Image → 3D (Phase 7) isn't routed by render: fal, then Ludo. The first provider in that order with a key and the capability wins. Every generation tool takes an optional `provider`. Replicate is last everywhere: it is the only one with `layers` and `depth`, and a fallback for background removal. |
| Effects | Deterministic effects are recipes on the asset (`effects`: baked into every frame; `variants`: extra animations such as `walk-hit`), applied at the end of `normalise_frames`. They survive re-normalising, regenerating and pivot changes, and never touch `raw/`. `base/` keeps the frames before effects for walk QA and collision shapes. A palette swap is usually a new asset (`derivedFrom`) with the source's raw frames and the swap baked in. |
| Tilesets | A tileset is an asset of kind `tileset`: the canvas is one tile, every animation is a tile (direction `default`), and `tileset.tiles` holds each tile's Wang corners and custom fields. That keeps normalise, QA, contact sheets, effects and the web app working on tiles. Tiles are only scaled (`align: 'none'`), and provider images are scaled to fill the cell rather than fitted. Export writes a tile-map options item whose layer carries the tile definitions and a demo map; maps themselves are the game's (or a level editor's) job. |
| Collision | One shape per asset (`rect`, `circle` or `polygon`, canvas px), computed from the pre-effect frames or given. `sprite` has no collision field, so export writes it as a plain `json` item, `<id>-collision`, relative to the pivot. |
| Skeletons | One skeleton file is shared by a game's characters; each character adds only its rest poses (`rig`). A motion is bone angles in the side view, projected per direction and retargeted as *rest joint + projected move*, so it needs writing once and adapts to any proportions (§6.6). PixelLab's `/animate-with-skeleton-v3` draws it. `animate_from_skeleton` is PixelLab-only: Ludo has no pose input. Painted styles use `animate_transfer_motion`, on Ludo's `/assets/sprite/transfer-motion` presets, which put one named motion on any character. Stick-figure guides as references were the alternative, but an edit model reads them far less reliably than a motion it was trained on. |
| Cut-outs | A character can also export as parts on bones, for the game to move at runtime (§7 "Cut-outs"). Motions are baked per direction as plain `MultiAnimation` options, four tracks a bone (`x`, `y`, `rotation`, `scale`), rather than exported as angles: the side view's angles would need the game to run forward kinematics and projection, and a limb swinging at the camera has to shorten, which a rotation can't show. The cost is size (about 130 KB for three motions in three directions) and no procedural aiming. A small runtime, `CutoutSprite`, is copied beside the exports because a game needs some drawing code, and it isn't in a published package yet. |
| Normal maps | A recipe on the asset, rebuilt by every normalise, like effects (§7 "Normal maps"). `bevel` (the default) is local and free: a rounded bevel from the outline plus brightness. `depth` measures the form with Replicate's depth-anything-v2, about $0.001 a frame. It's the only paid step in a recipe, so normal_map pays and normalising never does: depth is kept by the frame's hash. |
| Mockups | A mockup is a `scene` asset (one direction, `default`; canvas = the image). `decompose_layers` keeps its layers full-size in `layers/<genId>/`; `extract_objects` turns each object into its own single-direction `prop` asset (or into candidates for an existing asset), so props go through the normal normalise → export path. |
| Web app | Runs inside the MCP process on `127.0.0.1`, one per project, each on a stable port derived from the project path (4870–4969) unless `web.port` is set. Running instances register themselves, so a second MCP server or `atelier web` for the same project reuses the running one, and the header can switch between projects. `atelier web` runs it on its own when no MCP server is up. The client is Preact + htm loaded through an import map, with no build step. This replaces the earlier Vite plan: one less toolchain, and `npm install` still builds everything. |
| Deriving a style | `style_guide_derive` measures what can be measured and leaves the words to the MCP client's own vision: the images come back in the result, and Claude writes `promptPrefix` and the rest with `style_guide_update`. Decided with the user over two alternatives: local analysis alone leaves the most important field empty, and vision alone judges a palette and a pixel size by eye. A model call from the server would need a key and a cost for something the client can already do. |
| Budgets | A session is one `Project` instance, i.e. one MCP server process or one CLI run. Caps are `budgets.perSessionUsd` and `budgets.perSessionUnits` (`"ludo:credits"`, `"pixellab:generations"`). Non-USD units convert to USD through `budgets.usdPerUnit`. Phase 5 adds caps that outlast a process: `perDayUsd` / `perDayUnits`, summed from the ledger since local midnight; a queue run's `budgetUsd` (from `task_list`), counted from the run's start in this session; and a task's `policy.maxUsd`, counted from the ledger rows tagged with it. |
| Visual tasks | Markup is drawn in the asset viewer, not a separate editor, so it has the viewer's zoom, pan, playback and onion skin; `#/asset/<id>?task=<id>` points the tools at an existing task. Annotations are on the scope's stage, but masks and paint-overs are always on raw frames: that's what `edit_image` changes, and a normalised frame's pixels can't be mapped back to a raw one. One mask and one paint-over per task. Moving joints and editing a motion are applied at once (free); only the redraw is queued, as one `pose` task per animation. Reject is one `asset_revert` per baseline generation, then `cancelled` with `result.reverted`, rather than a new status. File URLs carry `?v=<mtime>`, so a page sees a changed frame without a reload. |
| References | Reference images are assets of kind `reference` (decided 15 Nov 2026), not files beside the style guide: that way the asset viewer's markup, tasks, provenance, `sources/` and `asset_revert` all work on them unchanged. Their images are the frames of `raw/stand/default`, kept as drawn (trimmed to what's visible, centred on one canvas as large as the largest, in whole working pixels), never fitted, normalised or exported, and labelled (`reference.labels`). Tools point at them as `ref:<asset>` (every image) or `ref:<asset>/<label or n>`, which also works on any other asset (its first raw frame per drawn direction). An asset's standing `references` are used by every generation that names none, so a sprite drawn from a turnaround keeps drawing from it. Drawing from a reference needs subject references, so it routes to PixelLab or OpenAI, never Ludo. A `scene` stays a mockup to take apart; everything here works on scenes too. |
| Renderer | One software rasteriser in plain JS (`web/render/raster.js`), imported by Node and by the web app, decided 16 Nov 2026 over three.js in headless Chromium (§14). Sprites are small, so it's fast enough (a 50k-triangle car at 256 px, 2× supersampled, in about 60 ms); plain float maths gives the same bytes on every machine where WebGL depends on the driver, so renders can be tested by hash; `npm test` renders offline with no browser; and there's no 150 MB dependency. three.js stays for the Model page's interactive orbit view only: every picture that becomes or judges a frame comes from the rasteriser. |
| 3D models | A model is a GLB in `assets/<id>/models/`, checked in like `depth/` (paid for, and every render depends on it), with its record on `asset.model`. It's stood on the ground with its footprint centred when loaded rather than rewritten, and `front.yaw` turns it to face `s`. Image → 3D goes to fal first (TRELLIS.2, cents, the most faithful in the study), then Ludo's `prop`/`hero`. A proxy rotation's GLB (Phase 4) counts as the model when there's no other. Frames rendered from a model are placed by the render, with one scale for every direction and the model's ground point on the pivot, so normalising only scales them (`animations.<a>.rendered`). |
| 3D motions | Motions are local rotations of VRM humanoid bones (§6.8), so every importer goes through one retargeter: the source rig is turned into VRM's frame by its up and left directions, then each bone by where it points at rest, so A-poses, z-up captures, rigs facing away and centimetres all come out the same (decided 17 Nov 2026). A motion moves a character as Phase 3's do: each joint is its drawn rest position plus the projected move from standing, so the character keeps its own rest pose. Skeleton motions keep Phase 3's 2D path, which passed its gate; converted to 3D (`motion_import { fromSkeleton }`) they agree with it to 0.4 px for the walk and 2 px for the run, from the arms' hang and the shoulders' height. FBX is read by three.js's FBXLoader in Node, with texture loading stubbed out, rather than in a browser page. |
| Rigged models | A rig is the asset's model with a skeleton and skin weights, kept beside it (`models/rig-<genId>.glb`, `model.rig`), rigged by Ludo first (1 credit; its 22-joint humanoid template named the Mixamo way, which Atelier's bone maps know, or its general rig for any body), else Meshy through fal for humanoids (decided 17 Nov 2026). Tripo isn't added: Ludo's general rig and its presets already move quadrupeds. Motions play on the rig in Atelier, by the importers' rest alignment run backwards, so any library motion is free once a model is rigged; a provider's clips (animation-only GLBs) play on it by joint name. Posing is linear blend skinning in the shared renderer rather than three.js's `AnimationMixer`, so tools and the web app agree and tests run offline. |
| Widgets | MCP Apps (Phase 10, decided 17 Nov 2026): one `ui://` document for every view, picked by `structuredContent.view`, rather than one per tool, so there's one build and one cache entry. It's linked when served from the same ES modules the web app imports (`web/ui/`), by a small linker for the shapes those files use (`src/mcp/bundle.ts`), with preact, htm and the ext-apps SDK inlined: no build step, and nothing loaded at run time. `structuredContent` stays small (no images, since a host may show it to the model); frames, candidates and exports come through app-only `ui_*` tools as data URLs. Human answers made in a widget go through `ui_request_submit`, the web app's submit, and reach Claude as a user message, so nothing waits on `job_wait`. |
| Tasks | Work you ask Claude for (§6.7) is files in `art/tasks/<id>/`, checked in with the game, attachments included: a task is art direction, like `reviewNotes`, and small. Decided 14 Nov 2026 (§14). Two writers share a file, so every write checks `rev` and is renamed into place. The default `policy.mode` is `auto` (`tasks.defaultMode`), since you can always reopen; `plan` is there when spend needs a go-ahead. Request changes with no conversation waiting always becomes a queued `edit` task: the feedback is otherwise lost, and cancelling a task you didn't want is one click. |

---

## 3. Architecture

```
 Claude (agent)                         You (built-in browser)
      │ tool calls (stdio)                    │ picks, reviews, pivots (HTTP)
┌─────▼────────────────────────────────────────▼──────────────┐
│ Atelier: one Node process                                   │
│  MCP tools  │ companion web app (127.0.0.1, same DB)        │
│  ───────────┴────────────────────────────────────────────── │
│  provider router │ image ops (local) │ QA + exporter        │
└───────┬──────────────────────────────────────┬──────────────┘
        │ REST                                 │ writes
  PixelLab · Ludo · OpenAI · Replicate    <game>/art/  →  game's content list
```

- **Provider adapters** implement one `Provider` interface (`src/providers/provider.ts`) and sit behind a router (`Providers` in `registry.ts`). The router picks a provider by the style guide's `render` value and by capability, and copies the style guide's provider settings onto the client before each call.
- **The pipeline** (`core/pipeline.ts`) wraps every paid call the same way. It checks the budget, submits, and saves the request and response to `sources/`. It records provenance and cost, then either imports a synchronous result or writes a pending job and waits. Finished results land in `raw/` or `candidates/`, mirrored.
- **REST, not the vendors' MCP servers.** One MCP server calling another cannot share budgets, provenance or file paths, and Claude would see overlapping tool sets.
- **Deterministic work runs locally and costs nothing:** normalise, mirror, slice, quantise, QA, export. It uses `sharp` plus hand-written RGBA loops where exactness matters.
- **ML steps with no good JS option** (matting, depth → normals, layer decomposition) go to Replicate (built for layers and matting) or, optionally, a Python sidecar.

---

## 4. Code layout

```
src/
  cli.ts                 atelier mcp | web | init | status | normalise | sheet | qa | export | export-project | usage | balance
  mcp/server.ts          MCP tool registrations (zod schemas, text + image results); starts the web app
  mcp/apps.ts            MCP Apps (Phase 10): the widget document and its URI, uiMeta, clientHasWidgets, the app-only ui_* tools
                         (Phase 20: ui_request, ui_pose_preview for the painters)
  mcp/bundle.ts          the linker that joins web/ui's ES modules and their libraries into the widget's one inline script
  mcp/workflow.ts        Phase 12: next_steps, each recipe as an MCP prompt, the playbook resource (atelier://playbook)
  mcp/kit.ts             Phase 13: kit_create, kit_update, kit_part_add, kit_sweep, pose_still
  mcp/models.ts          Phase 14: direction_audit, model_score
  mcp/review.ts          Phase 15: qa_review
  mcp/direction.ts       Phase 16: direction_note, template_list, template_save
  mcp/tiles.ts           Phase 17: generate_tiles_pro, tile_from_model, scene_layout, scene_blockout
  core/
    env.ts               .env loading (process.loadEnvFile), key lookup, stderr logger
    schema.ts            zod schemas: ProjectConfig, StyleGuide (+ ludo/openai provider styles), AssetRecord, AnimationSpec
    project.ts           Project class: paths, init, config/style/asset IO, frames IO, DB + session, provenance
    db.ts                SQLite (node:sqlite): jobs, ledger, sessions, human_requests; PendingOp / JobTarget types
    costs.ts             Usage type, recordCost, budgetStatus, assertBudget (BudgetError)
    pipeline.ts          runOp / collectPending / cancelPending; result importers (generic images, sheets,
                         PixelLab characters + animations with documented fallbacks); fit, mirror, prompts
    mirror.ts            symmetry checks (real views vs flips, front view vs itself), setMirror
    balance.ts           balances in one shape (meters), OpenAI prepaid estimate, CLI/MCP bars
    ops.ts               generateCharacter, animateFromPrompt (PixelLab or Ludo), animateTransferMotion, animateFromKeyframes, importFrames,
                         normaliseAsset (+ palette enforcement), contact sheet, quantise, palette extract, GIF, retime
    generate.ts          generateImage / variations, candidates, generateRotation, editImage, removeBackground,
                         generateCharacterFromImage (non-PixelLab characters)
    skeleton.ts          pure: humanoid bones, motion templates, track evaluation, forward kinematics, retargeting,
                         projection per direction, rest pose completion and fitting, boneEnds
    rig.ts               skeleton files, motions, rest poses (estimate/fit), guides, animateFromSkeleton
    proxy.ts             generate_rotation { method: 'proxy' }: the Directional Sprites chain, facing check, previews;
                         largestSource (the original behind a still, or its upscale)
    styleFrom.ts         Phase 21: styleFrom (another asset's style): PixelLab's style character and its figure's size,
                         style stills framed at a canvas's size for /generate-with-style-v2
    sheets.ts            Phase 21: Ludo's sheets after the fact (ludoSheets from sources/, editLudoSheet: edit, adjust,
                         rotate), upscaleStill, ludoSheetsFromModel (createDirectionalSprites from the rig)
    cutout.ts            parts cut along the bones (depth order, trunk, fragments, hidden limbs), drawPart, baked
                         MultiAnimation options, packing; buildCutout, setCutout; Phase 19: points, held items, part normals
    style.ts             style_guide_derive: applies what reference images measure as, hands them back for the wording
    normals.ts           normal_map: the recipe, depth bought and kept by frame hash, refreshNormals after each normalise, the review sheet
    pixelate.ts          pixelate: the recipe, its palette (the style guide's, or the asset's own, kept on the record), setPixelate
    revert.ts            asset_revert: what a generation's sources/ can restore, replayed through the importers' placing code
    layers.ts            scene assets, decomposeLayers, layer sets + sheet, extractObjects (→ prop assets, candidates or references)
    view.ts              the game's camera (Phase 7): viewSourceOf / pitchOf / viewOf an asset's camera (style.views by kind, asset.view; Phase 11), projectMove (§6.6 step 4), re-exports camera.js
    render.ts            Node side of the renderer: loadModel (GLB set on the ground, textures decoded by sharp, cached by mtime),
                         assetFrame (working canvas, ground point on the pivot), renderView, sharedScale, lightVector,
                         renderShadow (Phase 14: the mesh slid down the light onto the ground, as a mask)
    motions.ts           3D motions (Phase 8): the library ($ATELIER_LIBRARY_DIR) and art/motions/, lookup and use (copy in),
                         sampling, contacts, in place, turn, editing (trim, cross-faded loop, mirror, speed, resample),
                         motionFrom2D (Phase 3's side-view motions as 3D ones); Phase 18: strideReport, blendMotions
    vrma.ts              Phase 18: motionToVrma (a GLB with VRMC_vrm_animation, bones in VRM's T-pose), exportMotion
    videoMotion.ts       Phase 18: motionFromJoints (3D joints per frame → a motion), videoFrames (ffmpeg), motionFromVideo
                         (SAM 3D Body a frame) and importVideoOp
    meshyCatalogue.ts    Phase 18: a snapshot of Meshy's humanoid animation list (scripts/meshy-catalogue.py makes it)
    retarget.ts          SourceClip → Motion: bone maps (VRM/Unity, Mixamo/Rokoko, CMU, Unreal, SMPL, keywords), rest alignment;
                         the BVH parser
    importers.ts         glTF/GLB/VRMA clips (sampled at fps), FBX via three.js's FBXLoader in Node, SMPL(-H) .npz/.npy
    motionImport.ts      importMotionFile; Meshy's library through fal (importMeshy, on a 'mannequin' reference asset);
                         body_estimate (rest poses, or SAM 3D Body through fal) and their importers
    motion3d.ts          bodyFromRest, motionJoints3d / jointsAtFrame: forward kinematics, the ground lock by contacts,
                         the view at a direction's yaw, PixelLab's 18 keypoints as rest + projected move, with z
    rigmodel.ts          animated 3D characters (Phase 9): loadRigFile (bones mapped, rest alignment, ground), poseRigWithMotion
                         (motions on the rig, with the ground rules of motion3d.ts), poseRigWithClip, renderPosed, rigScale,
                         bodyFromRig; rigModel, addModelClip and their importers; animateFromModel (direct, pixel, video, keypoints);
                         renderAnimatedFrame (per-frame normals), performanceSheet, renderRigImages
    mannequin.ts         the mannequin through a motion (frames, a video: MP4 through ffmpeg or a GIF), its T-pose GLB, motionSheet
    models.ts            3D models: modelOf (incl. a proxy's GLB), generateModel + importModel, modelSheet, fitModelView,
                         renderModelImages, rotateFromModel (direct / pixel / redraw) + importRedraw + placeOnRender,
                         modelNormals, editModel (front, fit, primitives → GLB); Phase 14: measureStill (one still's
                         angle, never saved), poseYaw (SAM 3D's seed), redrawSheet (perImage), the engine and shadow frames
    audit.ts             Phase 14: directionAudit (drawnAt), renameStill, keepStillAsReference, DRAWN_OFF, directionOfYaw
    tournament.ts        Phase 14: modelTournament (entrants → generateModel each), scoreModel / scoreModels, reportCard
    blender.ts           Phase 14: blenderPath, renderBlender (one Blender run for every view, temp files under .atelier/)
    assistant.ts         Phase 15: the assistant's loop (Assistant: send, answer), its own tools (open_page, run_recipe),
                         prices by token (usageCost), the spend gate's approvals (Pending)
    review.ts            Phase 15: reviewPack (sheets, references, rubric), recordReview (asset.review), taskFromFinding
    work.ts              Phase 15: startWork / stopWork (headless Claude Code), listWork, mcpFor, scheduledRunDue
    scene.ts             Phase 17: scenePlacements, sceneLayout / writeSceneLayout, matteScene, latestMatte, sceneBlockout
    direction.ts         Phase 16: standing notes (notesFor, promptNotes, add/edit/removeDirectionNote, lessonDraft),
                         task templates (list/read/save/deleteTemplate, withTemplate, recipeArgs)
    references.ts        frame references and ref: specs (resolveRef, referenceImages), style and subject references (the asset's
                         standing ones by default), frontReference for providers that take one picture
    refsheets.ts         reference assets: placing images (trim, one canvas, labels), sheets split into figures (keyBackground,
                         splitSheet), createReference, extractReference (boxes, mask, a task's marks; cleanup), generateReference
                         (variations, turnaround, poses, custom; separate or sheet), the 'reference' job importer and revert
    tiles.ts             tileset assets, generateTileset (PixelLab Wang / sidescroller) + import, importTileSheet,
                         Wang naming, tile-map export (sheet, atlas, layer + demo map, autotile lookup), seam QA
    effects.ts           asset effects/variants applied after normalising, setEffect, palette-swapped copies,
                         collision shapes (box, feet, circle, convex polygon), collision export + preview image
    qa.ts                qaWalkCycle, qaReport (which keeps its last result on the asset, `qa`)
    kit.ts               character kits (Phase 13): the record (create, update, check), head anchors (trackAnchors, anchorsFor,
                         mirrorX, syncHeadPoints), the head lock (lockHeads, lockFrame, headKeep), parts (cutPart, cutKitParts,
                         partMismatch), villagers (roll, withUnderHat, compositeVillager), the sweep, addKitPart, sheets, kitExport
    posed.ts             pose_still (Phase 13): the stand cut along the rig's bones and moved into a motion's pose
    stage.ts             asset stages (Phase 12): STAGES_BY_KIND, stageFacts and assetStage from disk and the record, stageContext
    nextsteps.ts         next steps (Phase 12): pure rules → Suggestion { id, level you|fix|next, text, action (recipe, page or prompt), issue? }
    recipes/             recipes (Phase 12): recipe.ts (the Recipe type), one file per recipe (new-prop, new-character, add-animation,
                         fix-loop, vehicle-directions, audit-asset, what-next), index.ts (RECIPES), runs.ts (startRecipe → a run or a
                         recipe task; advance, resumeRuns, stopRun over recipe_runs)
    human.ts             pick / review / mask / pose / annotate / look requests: create, submit (applies the result), wait
    confirm.ts           Phase 20: NeedsConfirmation, a paid call's refusal the user may lift (asked by elicitation)
                         (marks the request watched), cancel; Request changes with nobody waiting → a queued task;
                         poseStarts / applyPoseEdit / previewPose, shared with the web app's joints page
    annotate.ts          numbering marks, drawing them on frames (annotate_frames, human_annotate's answer), QA findings as marks
    attachments.ts       per-frame attachment points: keyframes by hand or following a skeleton joint (raw → canvas per frame),
                         exportKeyframes (flips mirrored, variants their source's), the review sheet
    tasks.ts             the task queue: files with rev checks and atomic writes, queue order, the user's moves (queue,
                         cancel, accept, reopen, answer, references), claims (pid liveness, baseline, snapshot), Claude's
                         moves (update, block, plan, complete), the task's tagged generations, requests and spend;
                         markup (annotations, mask and paint-over on raw frames), Reject (revert to the baseline), briefs
    estimate.ts          estimateTask / estimateWork: median ledger cost per direction for the job kind and provider, list
                         prices, "unknown"; batch totals
    taskview.ts          what task_get shows: the scope's sheet, annotated frames, mask and paint-over, references;
                         the before/after sheet
    directions.ts        presets, provider direction mapping, default mirror map
  providers/
    provider.ts          Provider interface, capabilities, request types, pollJobs, ProviderError
    registry.ts          Providers: lazy clients from .env keys, routing by render + capability, style injection
    pixellab.ts          PixelLab v2 client (Provider + character endpoints), usage, character detail parsing, ZIP
    ludo.ts              Ludo client: images, edit, background removal, rotate, animate (+ keyframes)
    openai.ts            OpenAI Images client: generate, edit (multipart), token-priced usage
    replicate.ts         Replicate predictions: layers (qwen-image-layered), matting (bria), depth (depth-anything-v2), list-price usage
    fal.ts               fal.ai queue API: run(endpoint, input) for any model, imageTo3d (TRELLIS.2, Hunyuan3D, SAM 3D), resultModel
    images.ts            find/decode images in loosely typed provider JSON
  image/
    raw.ts               RGBA decode/encode, alpha bbox, blit, flips, resize, imageSize
    normalise.ts         frame normalisation + drift report
    symmetry.ts          silhouette mismatch (1 − IoU, aligned on the feet)
    strays.ts            connected components, stray fragment detection and removal
    objects.ts           objects in an image: components merged by pixel distance, specks dropped, backgrounds marked
    effects.ts           outline, drop shadow (ellipse / offset), hit flash, silhouette, palette swap; fixed order
    normals.ts           height from bevel + brightness (+ depth), Sobel normals, a frame under one light
    kitops.ts            kits (Phase 13): binary masks and morphology, HSV bands, drawPlaced (moved, scaled, turned), headOf,
                         headTemplate and findHead (matching a head near a seed, or over the figure)
    pixelate.ts          cells of one flat colour from a frame's most common shade, on a grid laid from an origin
    detail.ts            a source's fine detail put back on a layer that came back smaller
    fit.ts               fit any-size provider output onto the working canvas (trim, scale, stand on the baseline); fitSequence: a motion by one transform
    analyse.ts           what can be measured about a reference: pixel size from where colours change, colours, soft alpha
    palette.ts           palette files, median-cut extraction, quantise (redmean), off-palette / soft-alpha ratios
    gif.ts               animated GIF (sharp join)
    skeleton.ts          draws a skeleton, alone or over a frame
    sheet.ts             grid slicing/assembly, contact sheets
    annotate.ts          numbered boxes, pins and strokes on a frame; a mask tinted over its frame; a paint-over beside and over it
    markup.ts            masks (normalised black/white) and paint-overs (checked); paintoverEdit: paint laid over a frame, the
                         painted area grown into a mask
  export/
    export.ts            sheet + texture-atlas/sprite options + content list fragment; exportProject
    preview.ts           standalone preview HTML using the real packages
  web/server.ts          node:http JSON API + static client; Host/Origin checks
  web/assistant.ts       Phase 15: the tool host (Atelier's MCP server in-process, with the spend gate), the assistant's routes, streamed turns
web/                     client: index.html (import map), app.js (the shell: header, routes, redirects from the old routes), style.css;
                         cutout-runtime.js + .d.ts: CutoutSprite, copied to exports/ for games;
                         kit-runtime.js + .d.ts: KitSprite (Phase 13), copied to exports/ by a kit's export
web/pages/               one module per page: home, direction, production, studios, work, ship, settings (Phase 12's sections), asset,
                         new-asset, new-reference, task, request, queue, inbox, style, history, dashboard, export, rig (Joints),
                         model (the Model page: three.js orbit view, direction ring, fit, lit preview, box editor), motions
web/components/          shared by the pages: core.js (api, useApi, useRoute), viewer.js (pan and zoom), markup.js, mask-painter.js,
                         pose-editor.js, tasks.js, references-card.js, asset-editor.js (the viewer and its side panel), asset-tabs.js
                         (the Asset page's tabs), workflow.js (stage strip, next steps, recipe buttons and forms, runs, notifications)
web/ui/                  shared by the web app and the MCP Apps widget, importing only preact, htm and each other:
                         common.js, player.js (FramePlayer, IssueList), gallery.js (CandidateGrid), review.js, queue.js,
                         objects.js, meters.js, export-player.js (the export through the real packages); Phase 20: mask.js
                         (MaskEditor and the layer helpers), pose.js (PoseEditor, poseSegments), marks.js (drawMark,
                         MarkupEditor); widget.js (the widget's entry: App connection, views, sizing, full screen); ui.css,
                         widget.css (tokens from the host's variables)
web/widget-host.html, .js  the widget preview (/widgets): a minimal MCP Apps host in a sandboxed iframe
web/render/              shared by Node and the browser, plain ES modules with .d.ts: quat.js (quaternions), skin.js (skinned GLBs: loadRig, nodeWorlds, posedMeshes by linear blend skinning, invert), humanoid.js (VRM bones,
                         the typical body, forward kinematics, keypoints in 3D, the mannequin), camera.js (view and projection matrices,
                         column-major like three.js; fitScale), gltf.js (GLB read/write, accessors), raster.js (the renderer:
                         colour, lit, depth, normals, mask, parts; groundScene), primitives.js (box editor shapes, projected texture)
test/                    vitest, no network: fakes.ts (Ludo, OpenAI, Replicate, PixelLab skeleton endpoints), pixellab, ludo, openai,
                         replicate, objects, qa, web, export, normalise, mcp, resilience, mirror, balance, history, skeleton,
                         cutout, normals, pixelate, revert, tasks, view (vs three.js; §6.6 regression), render3d, models
                         (fake fal queue), rigging (skinning, posing against forward kinematics, Ludo and Meshy on fakes), motions (importers, retargeting, Phase 3 regression in 3D, Meshy and SAM 3D Body on fake fal), apps (the linker, the widget document, every view's data, picking and reviewing through ui_* tools, the fallback), attachments (keyframes by hand and following a joint, export), workflow (Phase 12: stages, next steps, recipes run and queued, prompts and the playbook, the web API, effect switches), routes (every web app route rendered in happy-dom against a real server, and the old routes' redirects), kit (Phase 13: a rigged mannequin as the body, its head ×2 as the bare head; cutting, anchors from the rig, the lock, villagers, the sweep's checks, export and KitSprite's rules, posed stills, add part on a fake Ludo, the Studio API), rigs (the mannequin, a walk and a rigged character, shared), fixtures (real responses from the live runs, and Phase 3's joints, in fixtures/)
scripts/verify-preview.mjs   headless check of a preview page (needs Playwright)
```

Stack: Node ≥ 22.13 (`node:sqlite`), ESM, TypeScript (strict, NodeNext), `@modelcontextprotocol/sdk` 1.x, `happy-dom` (dev: the routes test), `@modelcontextprotocol/ext-apps` 1.7 (the 1.x line matches SDK 1.x; 2.x needs SDK 2), `zod` 4, `sharp`, `fflate`, `preact` + `htm` (client only), `three` (the Model page; FBX reading in Node; tests compare matrices with it), `vitest`. `ffmpeg` is optional (MP4 mannequin videos; GIF without it).

---

## 5. Game project layout

```
<game>/art/
  atelier.json                     ProjectConfig
  .gitignore                       ignores assets/*/sources/
  style/style-guide.json           StyleGuide
  style/refs/                      reference images
  style/palette.hex, palette.png   palette (palette_extract), optional
  skeletons/<id>.json              Skeleton: bones, poses, motions; shared by the game's characters
  assets/<id>/
    asset.json                     AssetRecord
    sources/<genId>/               request.json, response.json, job-*.json, downloaded PNGs/ZIPs — never modified
    candidates/<genId>/01.png …    variations waiting to be picked, + target.json (where a pick goes)
    raw/<anim>/<dir>/0001.png      frames as generated or imported (provider output fitted to canvas × workingScale)
    frames/<anim>/<dir>/0001.png   normalised frames: fixed canvas, pivot, baseline, with the asset's effects; variant
                                   animations (<anim>-<variant>) are written here too
    base/<anim>/<dir>/0001.png     the normalised frames before effects (only while the asset has effects or variants)
    unmirrored/<anim>/<dir>/       a provider's real views of directions the asset flips (PixelLab draws every
                                   rotation): used by the symmetry check, and restored by asset_set_mirror "generate"
    layers/<genId>/01.png …        decompose_layers output: full-size RGBA layers aligned with the source, + layers.json
                                   (index, file, coverage, bbox per layer)
    masks/<hum id>.png             masks painted in the web app (opaque; white = change), for edit_image
    guides/<anim>/<dir>/0001.png   skeleton_render_guides: the skeleton of each frame on transparency, for use as references
    normals/<anim>/<dir>/0001.png  normal_map: one per normalised frame, rebuilt by every normalise
  motions/<id>.json                3D motions this game uses (Phase 8): its own, or copied from the library on first use. Checked in
    models/<genId>.glb             3D models (Phase 7): generate_model's, primitives-<hash>.glb from the box editor. Checked in
    depth/<sha256>.png             normal_map with method depth: light = near, at the frame's size, named by the hash of the
                                   pre-effect frame it was made from. Checked in, because it was paid for.
  exports/<id>/                    <id>.png, <id>.content.json, <id>.preview.html, <id>_<anim>_<dir>.gif,
                                   <id>-normals.png (normal_map), <id>-cutout.png (export_cutout)
  assets/<ref id>/                 a reference (kind 'reference'): asset.json with reference.labels, its images in
                                   raw/stand/default/0001.png…, sources/ for what was drawn. Never exported
  tasks/<tsk id>/                  task.json, refs/, mask.png, paintover.png: work queued for Claude (§6.7), checked in
  templates/<id>.json              task templates (Phase 16): reused instructions, a brief's animations, a recipe's inputs; checked in
  style/refs/                      also where New asset puts style references
  exports/content.json             export_project: every exported asset's items
  exports/cutout-runtime.js, .d.ts CutoutSprite, for games that play cut-outs
  .atelier/provenance.jsonl        one JSON line per generation/operation (checked in)
  .atelier/atelier.db              jobs, cost ledger, sessions, human requests (gitignored)
  .atelier/snapshots/<tsk id>/     a task's frames when it was claimed, for its before/after (gitignored)
```

**Pipeline stages:**

1. `sources/` keeps provider output exactly as received.
2. `raw/` holds frames split by animation and direction, unaligned. Output from providers that can't draw at an exact size (Ludo, OpenAI) is trimmed, scaled to fit canvas × `workingScale` (90% fill) and stood on the scaled pivot/baseline (`image/fit.ts`). Images that are already the right size are left exactly as they are.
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
  "budgets": {
    "perSessionUsd": 5,
    "perSessionUnits": { "ludo:credits": 200, "pixellab:generations": 40 },
    "usdPerUnit": { "ludo:credits": 0.02 },
    "perDayUsd": 10,
    "perDayUnits": { "ludo:credits": 400 }
  },
  "defaults": { "mirror": "flip" },
  "tasks": { "defaultMode": "auto" },
  "render": { "engine": "builtin", "samples": 16 },
  "web": { "enabled": true }
}
```

- `imageUrlPrefix` is how the game requests the sheet PNG, relative to the page that loads the content list.
- `processors` holds the names the game registered in `ContentManager.initialise({ processors })`.
- `web.port` is optional. Unset, each project gets a stable port from its path (4870–4969); the next free one up to +20 is used if it's taken. Projects created before 29 Oct 2026 have `"port": 4870` written in; delete it to get the per-project default.
- `defaults.mirror`: `flip` (default) or `generate`, for new assets' east-facing directions (`atelier init --mirror`, `project_init { mirror }`).
- `budgets` are enforced per session (see §2); `project.init` writes `DEFAULT_BUDGETS` ($5, 100 Ludo credits and 100 PixelLab generations a session, twice that a day). Units without a `usdPerUnit` rate count as $0 against `perSessionUsd`, but `perSessionUnits` still caps them. `perDayUsd` / `perDayUnits` cap the calendar day (local time) across sessions. `project_config_update` edits this file.
- `render` (Phase 14): what turns a model into frames. `engine: builtin` (default: the shared rasteriser, no install) or `blender` (Cycles light and soft shadows, Blender installed); the program is `$ATELIER_BLENDER`, else `blender` on the PATH (never from this file), `samples` Cycles samples per frame. Rigs always render built-in.
- `assistant` (Phase 15): the web app's assistant. `model` (default `claude-opus-5-5`), `effort` (`low` … `max`, default `medium`), `perDayUsd` (its own API spend a day, default 5), `maxSteps` (model calls for one message, default 30).
- `work` (Phase 15): unattended runs of the queue. `budgetUsd` (provider spend a run may make, default 2). The executable is `$ATELIER_CLAUDE`, else `claude`, and the daily time is this machine's (`schedules.json` in the config folder, by project root).
- **`MACHINE_ONLY`** (`schema.ts`): `render.blender`, `work.claude` and `work.schedule` are ignored here and refused by `updateConfig`, as this file comes with the game's repo and they'd let a cloned game run programs.
- `tasks.defaultMode`: `auto` (default), `candidates` or `plan`, for tasks whose `policy.mode` is unset (§6.7).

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
  "view": { "pitch": 35, "mode": "orthographic", "fov": 30, "directions": "compass-8" },
  "resolution": { "workingScale": 1, "downscaleKernel": "nearest" },
  "references": [],
  "providerStyle": {
    "pixellab": { "outline": "selective outline", "shading": "basic shading", "detail": "medium detail", "view": "low top-down",
                  "colorImage": "palette.png", "forceColors": false, "characterMode": "standard", "imageModel": "pixflux" },
    "ludo": { "artStyle": "Hand-Painted", "perspective": "High Angle", "styleImage": "refs/look.png", "animateModel": "forge", "animateDuration": 3 },
    "openai": { "model": "gpt-image-2.5-flare", "editModel": "gpt-image-2.5-sunburst", "quality": "medium", "background": "transparent" },
    "replicate": { "layersModel": "qwen/qwen-image-layered", "mattingModel": "bria/remove-background", "goFast": true,
                   "depthModel": "chenxwh/depth-anything-v2:b239ea33…" }
  },
  "notes": ""
}
```

- `render`: `pixel | painted | prerendered-3d`.
- `projection`: `three-quarter | side | top-down | abstract`.
- `palette.enforce`: `quantise | warn | off`. With `quantise`, `normalise_frames` snaps every normalised frame to the palette (and alpha to 0/255 for pixel art). With `warn`, it flags frames with more than 1% off-palette pixels. `qa_report` checks either way.
- PixelLab `characterFill` (default 0.85) is the share of the height above the baseline asked for as the character size (see §9.1). `proportions` is the default body shape for humanoid characters: a preset (`default`, `chibi`, `cartoon`, `stylized`, `realistic_male`, `realistic_female`, `heroic`) or multipliers 0.5–2 `{ headSize, armsLength, legsLength, shoulderWidth, hipWidth }`; `generate_character { proportions }` overrides it.
- PixelLab `detail` follows the character endpoints (`low detail | medium detail | high detail`); `highly detailed` is accepted and mapped. `characterMode: pro` costs 10–25 generations per character. `imageModel: pro` uses `/generate-image-v2`, which also takes `target_palette`, style images and references.
- Ludo `artStyle` / `perspective` default from `render` / `projection` (pixel → 16-Bit, painted → Hand-Painted, prerendered-3d → Stylized 3D; three-quarter → High Angle, top-down → Top-Down, side → Side-Scroll). `styleImage` routes images through `/assets/image/style`.
- OpenAI models must support `background: transparent`. `gpt-image-2` does not; the 2.5 models do.
- **`references`** are style references: images in `art/style/` whose look every new image should match (not their content). `generate_image`, `generate_variations` and `generate_character` send them to every provider that takes one: PixelLab stills (`/generate-image-v2` `style_image`, the first one) and pro characters (`/create-character-pro`), Ludo (`/assets/image/style`, unless `providerStyle.ludo.styleImage` is set) and OpenAI (input images on `/images/edits`). PixelLab's standard characters take none, and `generate_character` says so. Rotations, animations and edits start from existing frames, which already carry the style, so they don't use them. A tool's `styleReferences` replaces the list for one call (`[]` for none); `references` (subject references: a concept, an earlier design) is per call only. Tool paths are frame references or relative to the project root; style-guide files are relative to `art/style/`.
- Replicate models are `owner/name` (official models, latest version) or `owner/name:<version>` (community models need a version). Only the three defaults are in the price table; another model runs, but its cost isn't recorded.
- **`view`** (Phase 7) is the game's camera, §6.8. Unset fields keep the old behaviour. **`providerStyle.fal`**: `model` (`trellis-2` default, `hunyuan3d`, `sam3d`, or an endpoint id) and `endpoints` (name → fal endpoint id, to try another model without a code change).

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
  "effects": [{ "type": "outline", "colour": "#1a1020", "width": 1, "corners": false, "inner": false }],
  "variants": { "hit": { "effect": { "type": "hit_flash", "colour": "#ffffff", "strength": 1 }, "animations": ["walk"] } },
  "collision": { "type": "rect", "x": 26, "y": 54, "width": 13, "height": 7 },
  "status": "draft",
  "reviewNotes": "make the shield bigger",
  "provider": { "pixellab": { "characterId": "…", "animationGroups": { "walk": "…" } } },
  "history": ["gen_…", "op_…"]
}
```

- **`kind`:** `character | object | prop | tile | effect | ui | scene | tileset | reference`. A `scene` is a mockup to take apart (§10: `decompose_layers`, `extract_objects`). A `reference` holds images to work from and is never exported (§2 "References").
- **`reference`** (kind `reference`): `{ labels: string[], made?: import|extract|generate, mode?: variations|turnaround|poses|custom, from?: { sources, regions?, masked?, task? } }`. One label per image, unique, used in `ref:<id>/<label>`.
- **`references`** (any asset): standing subject references, `ref:` specs (or frame references and paths), sent with every generation of the asset that names none (`generate_image`, `generate_variations`, `generate_character`).
- **Defaults:** `baselineY = height − max(2, round(height/16))` and `pivot = (floor(width/2), baselineY)`. Props from `extract_objects` get a canvas of the object plus `padding` (default 2) on each side, with the baseline `padding` rows above the bottom.
- **`mode`** uses the values of `sprite`'s `SpriteAnimationRepeatMode`: `repeat`, `play-once-and-stop` and `play-once-and-reset`.
- **`contacts`** lists the 0-based frames where a foot is planted. `qa_walk_cycle` checks them; when unset, it records the set most directions agree on (if it's at most half the frames). `set` normalisation stands the contact frames on the baseline.
- **`reviewNotes`** holds the notes from the last `human_review`. `status` changes there or through `asset_update` / the web app.
- **`animationGroups`** maps our animation names to PixelLab `animation_group_id`s, used to find frames in `GET /characters/{id}`.
- **`attachmentPoints`** are in canvas pixels. Export converts them to offsets from the pivot. **`animations.<a>.attachments`** (`{ <direction>: { <point>: [{ frame (0-based), x, y }] } }`, canvas px) move a point frame by frame, each keyframe held until the next, as `sprite` plays them; flipped directions and variant animations use their source's, mirrored about the pivot column. `attachment_keyframes` writes them.
- **`kit`** (kind `kit`, Phase 13): `{ bodies, head: { asset, neck, scale, overlap }, slots: { <name>: { directions, z: { default, <dir> }, mask (folders under art/style/ with <dir>.png), tint, clips, joint, chance } }, parts: { <name>: { slot, asset, animation, z?, borrow?, skip?, lowest?, offset? } }, rules: { excludes, underHat }, tints: { <key>: { hue, saturation, value } }, bodyTints, cut: { threshold, minArea, exclude }, lock: { <body>: false }, skirt, anchors: { <body>: { <animation>: { <drawn dir>: [{ x, y, scale, rotation, cost, how }] } } }, joints, sweep? }`. The kit asset's canvas, directions and mirroring are the head's; its frames are the parts, cut; its pivot is the neck. `slots` and `tints` are `people.py`'s `PART_KINDS`, `SKIN`, `GREEN` and `BODY_BANDS` as data; `BORROWED` and `SKIPPED` are `borrow`, `lowest` and `skip`. A body of a kit also keeps `unlocked/` (frames before the lock) and `head` / `head-axis` attachment keyframes in every direction.
- **`qa`** (Phase 12): the last `qa_report`, `{ at, status, stage, counts: { error, warn, info }, issues (errors and warnings, the first 12) }`, recorded with `affectsExport: false`. Asset stages compare `at` with the last provenance entry that changes the export.
- **`effects`** (at most one of each type) and **`variants`** (name → `{ effect, animations?, shadow?, off? }`; an effect can carry `off: true` too, set by the web app's Finishing tab: kept, not applied) are explained in §7 "Effects". Variant animations are on the record with `derived: { from, variant }` and copy their source's frame count, fps and mode; they're rebuilt by every normalise, so don't edit them. A variant's `frames` (Phase 19) keeps only some source frames, recorded as `derived.frames`. A held item's layer (Phase 19) is an animation with `layer: { of, item }`.
- **`collision`** is in canvas pixels: `{ type: 'rect', x, y, width, height }`, `{ type: 'circle', x, y, radius }` or `{ type: 'polygon', points }`. **`collisions`** (Phase 19) is an animation's own: `{ shape?, directions?: { <dir>: shape }, frames? }` (frames 1-based).
- **`tileset`** (kind `tileset`): `{ terrains?, alignment, tiles: { <tile>: { corners?: { NW, NE, SW, SE }, fields, mask?, model? } }, shape?, chain?, provider: { pixellab?: { tilesetId?, tilesProId?, terrainIds? } } }`. Phase 17 added `mask` (`{ rule: edge | corner | outline, arity: 4 | 6, bits }`, how a tiles-pro tile connects), `model` (`{ asset, yaw }`, rendered by `tile_from_model`), `shape` (`square`, `hex`, `hex_pointy`, `octagon`, `oblique`), `chain` (`{ from, terrain }`) and `terrainIds` (terrain → PixelLab's base tile id, for chaining). Each tile is an animation of the asset (usually 1 frame) with direction `default`. `corners` are terrain names (Wang corner autotiling); `fields` are copied onto the tile definition for the game (`getLayerRectangles` tests them), set with `asset_update`. `alignment` is tile-map's `TileAlignment` (`bottom` for tiles taller than wide).
- **`rig`** is how a skeleton fits this character: `{ skeleton, rest: { <direction>: { animation, size, joints, source } }, body? }`, see §6.6. `body` (Phase 8) is its 3D body, §6.8.
- **`animations.<a>.motion`** (`{ id, pad }`, Phase 8) marks frames drawn by `animate_from_skeleton` from a 3D motion, as `skeleton` does for a skeleton motion.
- **`cutout`** (`{ animations?, directions?, overlap?, samples, points?, held?, normals? }`) is how `export_cutout` cuts this character up; `export_asset` repeats it. **`normalMap`** (`{ method?, strength?, bevel?, detail?, relief?, flipY? }`) is `normal_map`'s recipe. **`pixelate`** (`{ pixelSize, colours?, palette? }`) is `pixelate`'s, with the asset's own palette kept in `palette` when the style guide has none.
- **`proxy`** (`{ sourceHash, image?, model?: { file, url, generator, redrawn, back?, yaw? } }`) is the 3D stand-in `generate_rotation { method: 'proxy' }` built: what it was made from, the GLB in `sources/`, and which way it faces (§9.2). With no `model`, its GLB is the asset's model (`front.yaw` = −`yaw`).
- **`model.rig`** (Phase 9): `{ file, source, type: humanoid | quadruped | other, genId, humanoid, bones: { <VRM bone>: <joint name> }, joints, front?: { yaw, source: measured | human, against? }, clips: [{ name, file, preset? | prompt?, frames, fps, loop, genId }] }`. `front` is the rigged mesh's own turn to face s (§6.8). **`animations.<a>.rendered.motion` / `.clip`** mark frames `animate_from_model` rendered, so normals are rendered per frame in that pose; **`.at`** a still posed that far through it, and **`.rig`** frames rendered from the rig rather than the static model.
- **`placement`** (Phase 17): where a prop cut from a mockup stood, `{ scene, bbox (mockup px), x, y (where its pivot lands, mockup px), scale (mockup → working px, as cut), z (draw order: the bottom of its box), source (its layer) }`. `scene_layout` and a scene's export turn them into a layout in game px.
- **`directionNotes`** (Phase 16): standing notes for this asset, `[{ id, text, prompt, task?, by: you | claude, at }]`; the style guide has its own, with `kinds` to limit one to some kinds of asset. `buildPrompt` adds the ones with `prompt: true` to every prompt ("Always: …"); the rest only Claude sees. They don't change the export.
- **`review`** (Phase 15): the last art review, `{ at, by: vision | assistant | human, stage, summary?, findings: [{ severity: error | warn | note, mark: <an annotation>, task? }] }`. Written by `qa_review { findings }`, replacing the last; `task` is the edit task Fix this queued. It doesn't change the export.
- **`drawnAt`** (Phase 14): `{ "<animation>/<direction>": { yaw, pitch, iou?, source: model | vision | human, at } }`, where each still was really drawn (yaw in the directions' own terms: s 0, e 90). Written by `direction_audit`; it doesn't change the export.
- **`modelHistory`** (QA round): earlier `model` records, rigs included, newest last (ten at most), kept when a generation, a texture edit or `model_share` replaced them; `asset_revert` puts one back.
- **`model`** (Phase 7) is the asset's 3D model, §6.8. **`animations.<a>.rendered`** (`{ directions, output, scale, model }`) marks directions rendered from it: normalising only scales them, and `normal_map { method: 'model' }` renders their normals. `normalMap.method` takes `model`.
- **`animations.<a>.skeleton`** (`{ id, animation, pad }`) marks frames drawn by `animate_from_skeleton`: the motion they follow, and the transparent margin added around the raw frames so limbs had room.
- **`derivedFrom`** marks a palette-swapped copy; `palette_swap` with the same `newId` refreshes its raw frames from the source.

### 6.4 Jobs, ledger and human requests (`.atelier/atelier.db`)

| Table | Holds |
| --- | --- |
| `jobs` | One row per op (`gen_…`): asset, provider, kind (`character`, `animation`, `image`, `rotation`, `edit`, `remove-background`, `layers`, `tileset`, `skeleton`, `proxy`, `depth`, `reference`: images for a reference asset, with `reference: { labels, frame?, append?, split? }` saying where they go; Phase 7's `model`, with `model3d: { name, fromHash, direction }`, and `redraw`, a model render repainted, with `redraw: { animation, direction, width, height }`; Phase 8's `motion`, Meshy clips with `meshy: { actionIds, into }`, and `body`, SAM 3D Body with `body: { direction, width, stillWidth }`; Phase 9's `rig`, with `rig: { type }`, and `clip`, Ludo clips with `clip: { name, preset?, prompt?, loop }`), status (`pending`, `done`, `failed`, `cancelled`), and the `PendingOp` JSON (provider job ids with directions, character id, animation group, frame count, `target`). Synchronous ops are stored as `done` too, for history. |
| `ledger` | One row per paid call: session, provider, op, asset, `amount` + `unit` (`usd`, `credits`, `generations`), estimated `usd` (null when there's no rate), `estimated` flag, and `task` (Phase 5: the task a claim was held for; the column is added to older databases on open). |
| `sessions` | Session id, start time, pid. |
| `recipe_runs` | Phase 12. `run_…` rows: recipe, asset, status (`running`, `waiting`, `done`, `stopped`, `failed`, `interrupted`), the next step, args, state (kept between steps), a log of `{ at, step, note }`, `waiting_on` (`request:<id>` or `jobs:<genId>,…`), error, and the pid running it. |
| `conversations` | Phase 15. `chat_…` rows: the assistant's conversations, with `messages` (the Messages API's, as sent and received, thinking blocks included), `pending` (a paid call waiting for the user, and the turn it stopped), and their API spend. |
| `work_runs` | Phase 15. `work_…` rows: unattended runs of the queue, with status (`running`, `done`, `failed`, `stopped`), trigger (`cli`, `web`, `schedule`), budget, pid, a log of progress lines (the last 200), Claude Code's reported cost, its final report, and the error. |
| `human_requests` | `hum_…` rows: kind (`pick`, `review`, `mask`, `pose`, Phase 6's `annotate` and `look`, and Phase 7's `model`), asset, status (`pending`, `done`, `cancelled`), title, payload (with `task` when made under a claim), result, and `watched_until`: a `job_wait` polling it pushes this a few seconds ahead, so the server knows whether a conversation is still waiting. |

```json
{ "id": "gen_…", "kind": "animation", "provider": "ludo", "animation": "walk",
  "jobs": [{ "jobId": "…", "direction": "south" }], "target": { "stage": "raw", "animation": "walk", "sheet": true },
  "costRecorded": true, "task": "tsk_…", "request": { } }
```

A pending op is written before polling starts, and `job_wait` (or `asset_collect`) resumes it, so a timeout never loses work. Phase 0's `assets/<id>/pending.json` files are imported into `jobs` the first time the DB opens, then deleted.

**Where costs come from:**

| Provider | Source |
| --- | --- |
| PixelLab | `usage: { type: 'usd' \| 'generations', usd, generations }` on create responses and on background jobs |
| Ludo | `credits_charged` on the 202 job (refunded to 0 if it fails) |
| OpenAI | token `usage` × the price table in `providers/openai.ts` |
| Replicate | list prices (`REPLICATE_PRICES` in `providers/replicate.ts`) × `metrics.image_output_count`, or × `metrics.predict_time` for a model billed by the second, marked estimated; Replicate reports no cost |
| Anthropic (the assistant, Phase 15) | each response's `usage` (input, output, cache reads and writes) × `ASSISTANT_PRICES` in `core/assistant.ts`, marked estimated |

The cost is taken from the submit response when it's there, otherwise summed from the finished jobs.

### 6.5 Provenance (`.atelier/provenance.jsonl`)

Each line looks like this:

```
{ id, time, assetId?, op, provider?, endpoint?, request?, outputs?, note?, cost?, affectsExport?, task? }
```

`task` is set while the session holds a claim (§6.7), except on the web app's own edits (`web_edit`, `web_pose`, `web_motion`).

The id is also appended to `asset.history`. Requests are stored with image payloads redacted. `cost` holds the provider's usage for generations.

- Edits through `asset_update` and the web app are recorded (as `asset_update` / `web_edit`, the note listing the changed paths) only when something changed.
- `affectsExport: false` marks entries that leave the export as it was: status, notes, contacts, palette extraction, reviews that changed nothing else, masks, rest poses (unless the asset exports a cut-out: its parts are cut along the joints), and the scene's own `extract_objects` record. `Project.exportState(id)` calls an export **stale** when anything else was recorded after the last `export_asset`; `asset_get`, `asset_list`, `project_status` and the web app show it.

### 6.6 Skeletons (`skeletons/<id>.json`)

```json
{
  "version": 1,
  "id": "humanoid",
  "bones": [
    { "name": "root", "parent": null, "angle": 0, "length": 0 },
    { "name": "thigh_l", "parent": "root", "angle": 90, "length": 9 },
    { "name": "shin_l", "parent": "thigh_l", "angle": 0, "length": 9 }
  ],
  "feet": ["shin_l", "shin_r"],
  "poses": { "contact": { "thigh_l": 65, "shin_l": 5 } },
  "animations": {
    "walk": {
      "duration": 0.8, "frames": 8, "mode": "repeat", "contacts": [0, 4], "groundLock": true,
      "tracks": {
        "thigh_l": { "stops": [{ "progress": 0, "value": 65 }, { "progress": 0.5, "value": 112 }, { "progress": 1, "value": 65 }], "interpolationFunction": "ease-in-out-sine" },
        "root.y": { "stops": [{ "progress": 0, "value": 0 }] }
      }
    }
  },
  "keypointMap": { "pixellab": { "LEFT KNEE": "thigh_l@end", "LEFT LEG": "shin_l@end" } }
}
```

- **Angles** are degrees relative to the parent, in the side view of a character facing +x, with y down. A bone on the root hangs straight down at 90; 0 continues the parent. The templates put the thigh at 90 − forward swing, the knee at its flexion, the upper arm at 180 − forward swing (the torso points up at −90), and the forearm at −elbow flexion.
- **Tracks** are `AnimationOptions<number>` from `@basementuniverse/animation`, reduced to `stops` and `interpolationFunction`, eased within each pair of stops exactly as `Animation` does. A motion maps onto a `MultiAnimation` with one entry per bone, so the same file can drive runtime cut-out animation later. A loop needs a stop at 1 equal to the one at 0 (`skeleton_animate` adds it). `root.x` and `root.y` are extra tracks moving the body, in leg lengths.
- **Motion, once per skeleton.** The body moves in the side view; the file holds no per-direction data. This is why a track is an angle and not a position, and why the format differs from PixelLab's: 18 joints as fractions of one image can't be shared between bodies or directions.
- **Rig, per character.** `asset.rig.rest.<direction>` is `{ animation, size, joints, source }`: where the joints are in `raw/<animation>/<direction>/0001.png`, in that frame's pixels (PixelLab draws past the canvas, so not canvas pixels), keyed by provider label, with `source` `estimate`, `fit` or `human`. Mirrored directions have none.
- **`keypointMap`** ties provider labels to bone ends: `<bone>@start` or `<bone>@end`. Several labels can share an end (the eyes, ears and nose are all `head@end`). PixelLab's 18 labels are `NOSE`, `NECK`, and `LEFT`/`RIGHT` + `SHOULDER`, `ELBOW`, `ARM` (the wrist), `HIP`, `KNEE`, `LEG` (the ankle), `EYE`, `EAR`. `root` has no joint: it is the middle of the hips.
- **Other bodies** (Phase 18): `body: 'quadruped'` and `template` (the animal PixelLab takes depth from, default `dog`). Such a skeleton's labels are its own (a quadruped's 17: `HIPS`, `WITHERS`, `HEAD`, `NOSE`, `TAIL TIP`, and `FRONT`/`HIND` + `LEFT`/`RIGHT` + `SHOULDER`/`HIP`, `KNEE`, `PAW`), its rest poses carry those, and PixelLab gets them as a custom `rig` whose parents come from the bones (`pixellabRig`: up each label's bone chain; one root; `near`/`far` by which side faces the camera in that direction).

**Retargeting** (`core/skeleton.ts`), per frame and direction:

1. **Lengths come from the character.** Each bone's length is measured from the rest pose. Rest limbs hang upright, so screen height is divided by cos(pitch) to undo the camera, and width isn't. The skeleton's own `length`s are only proportions.
2. **Forward kinematics** runs in the side view, for the rest angles and the frame's angles, giving each bone end a `forward` and `down` offset from the root.
3. **The ground lock** (`groundLock`, on by default) shifts the body so the foot nearest its own rest height stays there, so the bob follows from the legs for any body. Each foot is measured against its own rest, because estimated legs differ in length (seen live: 20 px against 17) and comparing heights left the shorter leg's foot 1.4 px off its mark. `root.y` then adds to it, which is how the run leaves the ground.
4. **Projection:** with the character's facing on the ground `(fx, fy)` (x right, y towards the camera), a move of `(forward, down)` lands on screen at `(forward·fx, down·cos(pitch) + forward·fy·sin(pitch))`. Pitch comes from the view: side 0°, low top-down 30°, high top-down 50°. Sideways offsets (shoulder width) are never touched.
5. **The joint is its rest position plus that move.** Whatever is odd about a rest pose stays out of the motion, and two characters sharing a walk differ only in their bodies.

**Rest poses:** `skeleton_estimate` reads them with `/estimate-skeleton`, or with `method: fit` places a typical body in the sprite's bounds (a starting point, free). Head joints a view can't show are guessed from the rest of the head; other missing joints are reported, and that direction can't be animated. `human_pose` opens the skeleton editor: drag joints on each direction's still, nudge with the arrow keys, swap left and right, and play a motion on the unsaved pose. It covers every direction that is drawn, starting from a typical body where there's no pose yet. Moved poses are saved as `source: human`, an untouched new one as `fit`, and joints keep the provider's draw order. The result lists the skeleton animations drawn from the old joints.

**Margins:** the skeleton endpoints need joints inside the image, and a stride can leave it (top-down, a heel reaches lower than a standing foot). `animate_from_skeleton` keeps joints 2 px inside the frame by padding the first frame with transparency, by one amount in all directions, recorded as `pad`. Normalising removes it. Guides are drawn with the same room.

**Templates:** `walk-8` (contacts 0 and 4, left heel first), `run-6` (contacts 0 and 3; frames 2 and 5 have both feet off the ground) and `idle` (4 frames: the knees give and the arms settle). `skeleton_create` copies them into the file, so they can be edited like any motion.

### 6.7 Tasks (`tasks/<id>/`, Phases 5–6, built)

A task is work you ask Claude for. It's the reverse of a human request. You write it in the web app, it waits in a queue, and Claude does it in a later conversation ("Using Atelier, complete any queued tasks").

| | Who asks | Who does it | Where it lives |
| --- | --- | --- | --- |
| Job (`gen_…`) | Claude | a provider | `jobs` in the DB |
| Human request (`hum_…`) | Claude | you | `human_requests` in the DB |
| Task (`tsk_…`) | you | Claude | `art/tasks/<id>/` (files) |

```
art/tasks/tsk_…/
  task.json          Task
  mask.png           area that may change, on the raw frame maskAt: opaque, white = change (as masks/)
  paintover.png      your rough paint, RGBA, the size of the raw frame paintoverAt
  refs/              images dropped onto the task (the Task page, as data URLs)
```

```json
{
  "version": 1,
  "id": "tsk_…",
  "rev": 4,
  "kind": "edit",
  "title": "Staff pops in on the w, n and nw walks",
  "status": "queued",
  "priority": 0,
  "createdAt": "…", "updatedAt": "…",
  "createdBy": "you",
  "assetId": "hero",
  "scope": { "stage": "frames", "animation": "walk", "directions": ["w", "n", "nw"], "frames": [3, 5] },
  "instructions": "He holds the staff in his right hand on every frame. It must never appear mid-cycle.",
  "annotations": [
    { "id": 1, "type": "box", "at": "walk/w/3", "rect": { "x": 40, "y": 18, "width": 12, "height": 30 }, "note": "staff appears here" },
    { "id": 2, "type": "pin", "at": "walk/w/3", "x": 44, "y": 40, "note": "this is the hand that holds it" },
    { "id": 3, "type": "stroke", "at": "walk/n/4", "points": [[30, 20], [34, 12]], "arrow": true, "colour": "#ff3b30", "note": "tilt it this way" }
  ],
  "attachments": { "mask": "mask.png", "maskAt": "walk/w/3", "paintover": "paintover.png", "paintoverAt": "walk/w/3", "references": ["refs/staff.png"], "styleReferences": [] },
  "brief": { "animations": [{ "name": "walk", "frames": 8, "fps": 10, "motion": "walk" }, { "name": "shoot", "frames": 6, "beats": "draw on 1–3, release on 4" }] },
  "policy": { "mode": "auto", "maxUsd": 0.5 },
  "dependsOn": [],
  "claim": { "session": "ses_…", "pid": 4123, "at": "…" },
  "baseline": { "walk/w": "gen_…", "walk/n": "gen_…", "walk/nw": "gen_…" },
  "fromRequest": "hum_…",
  "result": { "summary": "…", "generations": ["gen_…"], "requests": ["hum_…"], "usd": 0.12, "units": { "ludo:credits": 2.4 }, "at": "…", "reverted": { "at": "…", "restored": ["walk/w"], "warnings": [] } },
  "thread": [{ "from": "you", "at": "…", "text": "…", "kind": "note" }, { "from": "claude", "at": "…", "text": "…", "kind": "question" }]
}
```

- **`kind`** helps Claude and the Queue page; it isn't a dispatch table. Claude reads the whole task and picks the tools. The kinds are:
  - `brief`: a new asset, from the brief form.
  - `edit`: change existing frames, with notes, annotations, a mask and/or a paint-over.
  - `regenerate`: redo an animation or a direction, with notes.
  - `animate`: add an animation.
  - `pose`: joints or a motion changed, so frames need redrawing.
  - `variations`: more options to pick from.
  - `reference`: on a reference or a scene. Cut out what the marks show (`reference_extract { taskId }`) and draw what the instructions ask for (`reference_generate`).
  - `note`: anything else, in words.
  - `note` from the Studio's Fix this (Phase 13): a kit sweep's issue in words, with what usually fixes it.
  - `recipe` (Phase 12): a recipe that needs judgement, from a web app button. `brief.recipe` is `{ id, args }`; `task_get` shows the recipe's steps with the inputs filled in, and the recipe prices it.
- **`status`:** `draft → queued → claimed → review → done`, plus `blocked` and `cancelled`.
  - `review` means Claude has finished. You accept it (→ `done`) or reopen it with a note (→ `queued`, and the thread grows).
  - `blocked` means Claude needs an answer. The question is the last thread entry, and answering it re-queues the task.
  - Tasks Claude creates start as `draft` unless you asked it to queue them.
- **`scope`** says which part of the asset the task covers, from the whole asset down to a frame range of some directions. Frames are 1-based and inclusive, like mask requests and frame references (`frames:walk/w/3`). An unset animation leaves out variant animations, which follow their source.
- **`priority`** is the queue position: lower first, then oldest. New tasks go to the end; the Queue page's drag sets 0, 1, 2…
- **`thread`** entries have a `kind`: `note`, `question` (blocks the task), `plan` (plan mode; blocks it too), `answer` and `reopen` (yours; both queue it again), and `status` (Claude's summary on completion).
- **`createdBy`**: `you` (the web app) or `claude` (`task_create`). **`fromRequest`**: the review whose Request changes made it.
- **`at`** is a frame reference without the stage. An annotation's stage is `scope.stage`; `maskAt` and `paintoverAt` are always raw frames, because that's what `edit_image` changes. Positions are in that frame's pixels; raw frames can be bigger than the canvas.
- **Markup** (Phase 6) is saved with `POST /api/tasks/:id/markup`: annotations, and the mask and paint-over as PNG data URLs checked against their raw frame's size (an empty one is refused; `null` removes it). Only while the task can be edited.
- **`brief`** (a `brief` task from New asset): the animations wanted, each with frames, fps and mode, and the beats in words or a skeleton `motion`. **`attachments.styleReferences`** are relative to `art/style/`. `task_get` shows both, and hands Claude the attachments as project-relative paths.
- **`result.reverted`**: set by Reject, with what was put back and what couldn't be.
- **`policy.mode`** sets how far Claude goes on its own. The default comes from `atelier.json` `tasks.defaultMode`.
  - `auto`: generate, normalise and QA, then leave the result for review.
  - `candidates`: stop at a pick. Claude generates variations and leaves a pick request linked to the task.
  - `plan`: spend nothing. Claude writes a plan and an estimate in the thread and sets the task `blocked`.
  - **`maxUsd`** caps one task: the estimate is checked before anything is submitted, and the ledger afterwards.
- **`baseline`** records the generation each part of the scope came from when the task was claimed (the newest generation `asset_revert` can restore for that animation/direction). That makes rejecting a result one `asset_revert` per entry: **Reject** on the Task page (Phase 6). The claim also copies the scope's frames to `.atelier/snapshots/<id>/`, for the before/after on the Task page and from `task_complete`.
- **`rev`** goes up on every write. A write that was based on an older `rev` is refused, because the web app and a Claude session can both write a task at the same time. Writes go to a temp file that is then renamed into place.
- **`claim`** goes stale when its pid is no longer running (the same test as the web app registry), so a crashed session never holds a task: the next `task_claim` takes it over, with a warning.
- **Tagging:** while a session holds a claim, every provenance entry and ledger row it writes carries `task: "tsk_…"`. History and the task's spend then list what was done for it, without every tool needing a `taskId` argument. With several claims (a batched run), an entry goes to the newest claim on its asset, else the newest claim. Pending ops carry the task too, so a cost recorded when `job_wait` collects later is still tagged. Human requests made under a claim store it in their payload, so `task_complete` lists them. The claim is checked against the file on every tag, so a task cancelled in the web app stops collecting at once.
- **Dependencies:** `task_claim` refuses until every `dependsOn` task is in `review` or `done`.
- **Who may change what:** the brief (kind, title, asset, scope, instructions, policy, dependencies, references) can be edited while the task is a draft, queued or blocked. Once claimed it's fixed; Claude writes only the thread and `result`.

**Why files and not the DB** (decided 14 Nov 2026): a task is art direction, like `reviewNotes`. It's worth keeping in git next to what was made from it. The DB is gitignored and holds operational state that can be rebuilt or lost. A queue of a few dozen small JSON files is cheap to list.

### 6.8 Views, models and motions (views and models built in Phase 7; motions and bodies are Phases 8–9)

```
art/motions/<id>.json                 3D motions this game uses: its own, or copied from the library when first used
art/assets/<id>/models/<genId>.glb    3D models of the asset: generated, or built from primitives in the web app
$ATELIER_LIBRARY_DIR/motions/<id>.json  motions shared by every game on this machine (default ~/.local/share/atelier/library/)
```

Renders aren't stored: the same model and view give the same pixels, so they're rebuilt when needed. Renders sent to a provider go to `sources/` with the request, as every input does.

#### The view (`style.views`, and `asset.view`)

The game's camera, as numbers. Today the projection is a word (`three-quarter`) that each provider maps to its own camera, and the skeleton turns it into a pitch (§6.6 step 4). Phases 7–9 render and project in 3D, so the angle has to be exact and shared:

```json
"view": { "pitch": 35, "mode": "orthographic", "fov": 30, "directions": "compass-8" }
```

- **`pitch`** is how far the camera looks down from level, in degrees. The default comes from `projection`: side 0, three-quarter 30, top-down 50, the numbers §6.6 already uses, so existing motions project exactly as before.
- **`mode`** is `orthographic` (the default: sprites have no perspective) or `perspective`, with `fov` (vertical, degrees) and the camera far enough back to frame the model.
- **Yaw** is how far a figure is turned from facing the camera, positive towards facing screen-right: `s` 0, `se` 45, `e` 90, `n` 180, `w` −90. That is Ludo's camera rotation mapping as found live (§9.2), so the two agree.
- **Two new direction presets**, since `sprite` takes free-form names: `compass-16` (`s ssw sw wsw w …`) and `yaw-32` (`y000 y011 y023 … y349`: 11.25° steps named by whole degrees). Mirroring maps a yaw θ to −θ, as `{ e: w }` does today.
- **Measured, not described.** `model_fit_view` finds the pitch an image was drawn at (§12 Phase 7 step 5). Fitted on a few of a game's assets, it gives `style_guide_derive` a `pitch` to propose, per kind.
- **A camera per kind of asset (Phase 11).** One game can draw its characters nearly level and its vehicles from well above (the Recycling Centre: 1° and 55°), so the style guide holds `views: { default: View, byKind: { <AssetKind>: Partial<View> } }`, and an asset may set its own `view` (a `Partial<View>`). An asset's camera is the default, changed by its kind's, then by its own (`viewSourceOf(style, asset)` in `core/view.ts`, which also says which layer set it). `viewOf`, `pitchOf`, `cameraPitch` and `directionView` take the asset, so renders, fits, guide videos, mannequins and skeleton projection all use it; with no asset (a motion's own sheet), the default. A style guide with the old `view` reads it as `views.default` (a `z.preprocess` on `StyleGuide`), and is written back as `views`; `style_guide_update { view }` still works, as a patch to `views.default`. The Model page says which camera it uses and where it came from (`camera` in `GET /api/assets/:id/model`).

#### Models (`asset.model`)

A 3D stand-in for an asset. Stored as GLB with +Y up, the asset's front facing +Z (direction `s`), and the ground at y = 0 under the pivot.

```json
"model": {
  "file": "models/gen_….glb", "source": "fal:trellis-2", "fromHash": "…", "genId": "gen_…",
  "front": { "yaw": 90, "source": "fit" },
  "fit": { "direction": "s", "pitch": 41, "yaw": 3, "scale": 18.2, "offset": [0, -3], "iou": 0.94, "frame": "stand/s/1", "source": "fit" },
  "primitives": { "shapes": [{ "type": "box", "position": [0, 0.5, 0], "size": [2, 1, 1], "rotation": [0, 0, 0] }], "texture": { "frame": "stand/s/1", "pitch": 41, "yaw": 3, "scale": 18.2, "offset": [0, -3] } },
  "pose": { "rotation": [[0, 0, 0, 1]], "translation": [[0, 0, 2]] },
  "tournament": "tour_…",
  "score": { "at": "…", "iou": 0.957, "colour": 0.105, "flat": { "whole": 0.6, "head": 0.89 }, "total": 0.926,
             "stills": [{ "key": "stand/s", "yaw": -38.5, "pitch": 14, "iou": 0.972, "colour": 0.08 }] }
}
```

As built: the GLB isn't rewritten. Loading stands it on the ground (lowest point at y = 0, footprint centred), and `front.yaw` (`source`: `default`, `fit` or `human`) turns it. `fit.scale` is canvas px per model unit, and `fit.offset` canvas px from the pivot to where the model's ground point lands in the source; `fit.yaw` is the turn beyond the direction's yaw once `front.yaw` is applied. `primitives.shapes` sizes are in model units (box: width, height, depth; cylinder: diameters and height; sphere: diameters), turned about x, then y, then z. `pose` is what SAM 3D returned. `rig` is Phase 9.

- **`front.yaw`** turns the model so its front faces `s`. Generators don't agree on which way is forward: in Phase 4 one model came back a quarter-turn round (§9.2). `source: 'human'` is a front set by hand (`'manual'` is read as it).
- **`rig.front`** (QA round) is the rigged mesh's own front. Riggers hand back their own copy of the mesh: seen live, a Ludo hero model needed −90° while its Ludo humanoid rig faced +Z already, so applying `front.yaw` to the rig (as Phase 9 did) turned every rig render a quarter round. For a humanoid it's read from the skeleton: the rest alignment's `G` (rig → VRM's frame, built from up and the left hip) says where the rig's +Z front is, snapped to a quarter-turn within 10°. For other bodies the rig is rendered from four sides at its four quarter-turns against the model at its front, scored by silhouette and colour, a tie keeping 0; that one is measured again (`against`) if the model's front changes. Rigs saved before this get it measured the first time they're rendered.
- **`colour`** (QA round): `{ gamma, source: fit | human }`, texture colours raised to `gamma` in every render. TRELLIS.2 bakes a de-lit albedo (a light tan skin's texels measured about (118, 74, 43) against the still's (178, 133, 86); the renderer does no colour conversion, and the material's factors were 1), so `model_fit_view` matches the render's mean luminance to the still's where both cover the frame, by bisection over 0.3–1, when the render is at least 15% darker.
- **`fit`** is the view the source image was drawn at, with the silhouette IoU it reached.
- **`tournament`** and **`score`** (Phase 14): the round of `generate_model { candidates }` that made it, and how it scored against every still (`model_score`): the mean IoU less 0.3 × the mean colour distance, less 0.1 for each flat-model sign on a character, with each still's own fit.
- **`primitives`** is set when the model was built from boxes, cylinders and spheres on the Model page (§12 Phase 7 step 6) rather than generated. The GLB is rebuilt from it.
- **`rig`** (Phase 9) is the skeleton a provider put in the GLB, and its map to the humanoid bones below.
- The `proxy` record (§6.3) becomes a model with `source: 'ludo'`.
- **Checked in, like `depth/`,** because it was paid for and every later render depends on it. Generated GLBs run to several MB (Ludo's were 6.6–7.3 MB), so that's an open question (§14).

#### Motions (`art/motions/<id>.json`, and the library)

3D bone rotations over time, for any humanoid.

```json
{
  "version": 1,
  "id": "sword-slash",
  "name": "Sword and shield slash",
  "bones": "vrm-humanoid",
  "fps": 30, "frames": 28, "loop": false,
  "contacts": { "leftFoot": [[0, 27]], "rightFoot": [[0, 10], [18, 27]] },
  "root": { "inPlace": true, "translation": [[0, 0.98, 0], "…"] },
  "rotations": { "hips": [[0, 0, 0, 1], "…"], "spine": ["…"], "leftUpperArm": ["…"] },
  "source": { "kind": "mixamo", "file": "Sword And Shield Slash.fbx", "license": "Mixamo: use in games; the files mustn't be redistributed", "redistributable": false },
  "tags": ["attack", "melee"]
}
```

- **Bones are VRM 1.0 humanoid bones** (`hips`, `spine`, `chest`, `neck`, `head`, `leftUpperLeg`, `leftLowerLeg`, `leftFoot`, `leftUpperArm`, …; 15 required, up to 55 with fingers). Rotations are local quaternions in VRM's *normalised* space, where every bone's rotation is identity in a T-pose facing +Z with +Y up. A motion then doesn't depend on any one rig's bone axes: retargeting copies rotations, and only the lengths come from the character. It's the convention three-vrm and VRM Animation (`.vrma`) use, and maps to it from Mixamo, Unity, Unreal and SMPL are published.
- **Samples, not keys,** at `fps`. Motion capture is dense anyway, and samples keep importing exact. A second of body motion is about 25 KB at 4 decimals.
- **`root.translation`** is in hip heights, so a jump scales to the character. `inPlace` strips forward travel, which is kept separately for root motion.
- **`contacts`** are frame ranges with a foot planted. They're detected on import from the foot's height and speed, and can be edited. When an animation is drawn from the motion they become its `contacts`.
- **Why JSON and not a standard file as the store.** BVH has an Euler order per joint and no rest convention, and FBX is binary and proprietary: both are import formats only. VRMA is the right standard, but it's binary glTF, so it diffs badly and every edit needs a writer. JSON matches the skeleton files (§6.6) and goes through zod like everything else. VRMA is read; writing one (so a motion can leave Atelier) isn't built yet.
- **As built (Phase 8):** bones left out of `rotations` are identity, and samples are rounded to 4 decimals. `root.translation[f][1]` is the hips' height (about 1 standing); with `inPlace`, x and z are what's left once the straight line from the first frame to the last (`root.travel`) is taken out. `source.kind` is the format (`bvh`, `fbx`, `gltf`, `vrma`, `smpl`), `meshy` (with `actionId`), `skeleton` (converted from a side-view motion, which keeps §6.6's ground rule), or since Phase 18 `blend` (`motion_blend`) and `video` (`motion_from_video`). Contacts are found on the typical body: within 6% of a hip height of the foot's lowest, moving slower than half a hip height a second. Imports are turned to face +Z on their first frame.
- **The library** is shared by every game on the machine. A project looks an id up in `art/motions/` first, then in the library. Using a library motion copies it into `art/motions/`, so a game repo is reproducible on its own; the copy keeps `source`.
- **Edit history** (`motions/.history/<id>.json`, `MotionHistory` in schema.ts, beside the motion in the game or the library): the motion as imported (`original`), the edits since (`steps`, each a `motion_edit` without its id, renames and `saveAs`, with its notes), the undone ones (`undone`, the next to redo last) and `head`, the sha1 of the motion file they wrote. The motion file is always `original` with `steps` replayed, each compacted as it was saved, so undo, redo and revert (`motion_edit { history }`, `POST /api/motions/:id/history`) only move steps between the lists and write the replay; revert undoes every step, so redo steps forward again. An edit that changes nothing isn't a step, and a new one clears `undone`. A rename moves the history; `saveAs` gives the copy the source's history plus that edit. A history whose `head` doesn't match the file (it was changed outside Atelier) is ignored and replaced by a new one on the next edit; importing over a motion (`overwrite`) drops it. `useMotion` copies it into the game with the motion. Motions edited before this existed (21 Nov 2026) start their history from how they are.
- **Deleting** (`motion_delete`, `DELETE /api/motions/:id`) removes the file and its history, the game's copy first; it lists the game's animations drawn from it (by `motion.id` or `rendered.motion`) when no copy is left.
- **Measuring a motion** (QA round). A pose distance between two frames is every bone's turn summed (radians) plus 5 × the hips' move (hip heights; every axis in place, else height). A **typical step** is the median between neighbouring frames. A loop's **seam** is the bones' and the hips' jumps from its last frame to its first, each against its own typical step (the hips' at least 0.015 hip heights), the worse of the two: summed together, Mixamo's walk's 0.09 hip-height jump read as half a step, and it was the hitch. A **duplicated end frame** is a last frame within a quarter of a step of the first by the bones alone; such a loop plays over n − 1 frames (`loopSpan`, which sprite timing, video guides and sheets use). A **cycle** is, for each period P (from n/8), the start a whose pose comes back closest at a + P, local minima only (P ± 1 around a true period score about a step), a period at most 0.6× another preferred when its score is within 1.5× + 0.25 (hips that drift make two strides score better than one). **Drift** is the mean change per cycle of the hips' height and of each bone's pose. `motion_get` and `motion_list` report them. Measured live: Mixamo's walking repeats every 31 frames and sinks 0.093 hip heights a cycle; walking-carrying's stride is 43 frames (40–82).
- **Notes** (`motion.notes`) say what a motion is for; `motion_edit { saveAs }` records the motion it was made from in the copy's history (`from`), which `motion_list` and `motion_get` show with its edits.
- **Licences travel with the motion.** `redistributable: false` (Mixamo) means the file mustn't be published, for example in a public repo. Exports are frames, never motion files, so a shipped game carries none of them.

#### A 3D body per character (`asset.rig.body`)

Bone lengths and offsets in 3D, in the frame's pixels, alongside the 2D rest poses Phase 3 already keeps. From the rest poses, the front view gives widths, the side view gives forward offsets, and both give heights after undoing the pitch (§6.6). SAM 3D Body can estimate it from one still instead, and in Phase 9 it comes from the rigged model. The humanoid template fills in whatever is missing.

As built: `{ source: 'rest' | 'sam3d' | 'model' | 'default', hipHeight, offsets: { <bone>: [x, y, z] }, tips: { head, leftHand, … }, from }`, every VRM bone's start relative to its parent's in the T-pose, in px. From rest poses, each limb is the longest it looks in any direction (a limb seen end-on only looks shorter), with heights divided by cos(pitch); widths come from the most frontal direction; the torso from the hips' middle to the neck. When an asset has no body, it's measured from its rest poses each time it's needed, and not saved. SAM 3D Body's keypoints give proportions, scaled to the rest poses' hip height (or, with none, to the legs in the image).

---

## 7. Frame processing (as built)

### Normalise (`src/image/normalise.ts`)

1. **Decode and scale.** Each frame is decoded to RGBA. If `workingScale ≠ 1`, it is resized by `1/workingScale` with the style guide's kernel.
2. **Find the content.** The alpha bounding box of each frame is computed, counting pixels with alpha > 8.
3. **Work out the shift.**
   - `align: 'set'` (the default) uses **one shared offset** for the whole animation/direction. It moves the median content centre-x to `pivot.x` and the **ground row** to `baselineY`: the contact frames' lowest row when `contacts` are set, otherwise the lowest row that at least a quarter of the frames reach (within `tolerance`). This keeps the bob and sway the provider drew, which is right for cycles. (Until 29 Oct the median lowest row was used, which put a walk's bob on the baseline and sank the planted frames below it.)
   - `align: 'frame'` aligns each frame individually, which is right for loose, unrelated frames.
4. **Paste.** Each frame is blitted onto a transparent canvas of the asset's size.
5. **Report.**
   - Per frame: `offset`, `driftX` (content centre − pivot.x), `driftY` (lowest row − baseline, negative means floating), content size, clipped pixels and flags. A frame is flagged when it sinks more than `tolerance` (default 1) below the baseline, when content is clipped, when it is larger than the canvas, or when it is empty. Floating is only flagged with `align: 'frame'`: in a set it is the motion (QA: the 2 px walk bob was being reported as a fault).
   - Per set: `wobbleX` and `bounceY` (the range of each across the frames).
6. **Mirror.** Mirror targets are skipped during normalisation and produced afterwards by `flipAroundColumn(img, pivot.x)`, a mirror about the pivot column. At the `raw` stage a plain full-canvas flop is used instead.

### Palette (`src/image/palette.ts`)

- **Palette files** have one `#rrggbb` per line, with `;` or `//` comments. `palette_extract` also writes a 1px strip PNG, which PixelLab takes as `color_image`.
- **Extraction** uses median cut over all frames' opaque pixels, weighted by count, so the palette is shared across frames. When there are no more distinct colours than the limit, they are kept as they are.
- **Quantising** maps each pixel to the nearest palette colour by "redmean" weighted RGB distance, cached per colour. For pixel art, alpha is snapped to 0 or 255 at 128.

### QA (`src/core/qa.ts`)

- **`qa_walk_cycle`** checks each non-mirrored direction of one animation's normalised frames. It measures:
  - the lowest opaque row on each contact frame against the baseline, and whether any non-contact frame reaches lower than the contacts;
  - the loop seam: the last → first frame difference against the median step (flagged above 1.75× and above 1.25× the largest in-cycle step, or below 0.15× for a held frame), and any step inside a loop below 0.15× the median (QA: two PixelLab frames 33 bytes apart went unreported while only the seam was checked);
  - silhouette area wobble (flagged above 15%, or 25% for animations drawn from a skeleton, whose stride opens and closes the outline on purpose: live, 15–16% on all three side-on walks and 3–5% on the four front and back ones, largest at contact and smallest at passing) and centre-x sway. Sway is flagged above 8% of the canvas width; a skeleton animation may also sway as far as its motion asks plus 2 px, because a side-on stride moves the outline's centre (asked 5.2 px, drawn 5.5, limit 5.1 on a 64 px canvas; every live direction came within 0.3 px of its request).
- **Stray fragments** (`image/strays.ts`): 8-connected components of visible pixels; any smaller than 1% of the largest is a stray. `qa_report` warns about visible ones (some pixel above alpha 64); `clean_strays` removes them from raw frames (mirror targets are re-flipped) and re-normalises. QA: a painted walk had a grey sliver under the feet.
- **Mirror check** (`core/mirror.ts`): silhouettes only (lighting makes colours asymmetric anyway), compared as 1 − IoU after standing both on the same spot. With a provider's real view of a flipped direction (kept in `unmirrored/`), it compares that against the flipped source; otherwise the front view against its own mirror image. Above 8% it warns, at import (`generate_character`, `generate_image`, `generate_rotation`) and in `qa_report`.
- **Following the skeleton** (`qaSkeletonFollow`): for animations with `skeleton`, the share of each frame's requested limbs, sampled a pixel apart, that lie on visible pixels of the raw frame. Below 0.97 it warns with the frame numbers. Live, every one of 56 frames scored 1.00 against its own skeleton, and 0.86–0.93 against another frame's wherever the two poses really differ. The test first proposed here, "joints on the sprite", can't do this: the wrong pose still lands 83–100% of its joints within 2 px. A frame whose limbs lie inside the body in both poses isn't caught.
- **Proportions against the stand** (`qaProportions`, QA round): for characters, each direction of an animation against the same direction's stand at the same stage: the mean of each frame's widest silhouette row (alpha above 40, pixels counted) in its top 35% (the head, on a chibi) over the stand's, and the height likewise. Below 0.88 (back views, yaw beyond 112.5°, 0.83) it warns. Live, the same still and guide gave 0.77 and 0.93 in two runs; walks guided by the character's own rig measured 0.86–0.96, the mannequin-guided ones 0.62–0.69. `qa_walk_cycle` reports it per direction, and `qa_report` for every animation.
- **Hands** (`qaHands`, QA round): for animations drawn from a humanoid rig's motion (`action: model:motion:<id>`) whose hands are on average a fifth of a hip height ahead of the hips, each side-on direction's raw frames are tested for anything drawn within 2.5% of the figure's height of where the rig's hands project, mapped by the figure's height, its bottom and the centre of its thighs (rows 55–75%, which arms don't move). Fewer than half the frames holding → a warning. Live, a carry-walk drawn with the arms at the sides passed every other check.
- **Edits** (QA round): an edit is brought to its frame's size rather than refitted, and checked against the frame: outside the mask its silhouette must overlap the frame's by 90%, and its figure keep its height within 12%, its centre within 10% of its height, and not newly touch the edge. A masked edit that passes takes only the masked area (grown and feathered 3 px, mixed premultiplied); one that fails isn't applied and is kept as a candidate.
- **Backdrops** (`hasBackdrop`): a frame whose content fills its own box, corners included, is a background nobody took off, even at alpha 240. Tiles and scenes are exempt. Seen live: a prop on a painted dark panel passed every other check.
- **`qa_report`** runs every check for an asset: no normalised frames, empty or mis-sized frames, content touching the canvas edge, backdrops, soft alpha in pixel art (over 2% of visible pixels), off-palette colours, missing directions, frame counts that differ between directions, walk-cycle QA for `walk`/`run` or any animation with contacts, and skeleton following. The status is `pass`, `warn` or `fail`.

### Effects (`src/image/effects.ts`, `src/core/effects.ts`)

After `normalise_frames` has written `frames/` (and mirrored it), an asset with effects or variants has, for each animation it normalised:

1. the plain frames copied to `base/`;
2. its `effects` applied to `frames/` in a fixed order, whatever order they were added in: palette swap → outline → hit flash / silhouette → drop shadow (so an outline never wraps the shadow);
3. for each variant whose `animations` (default: every non-derived animation) include it, `<anim>-<variant>` written from the base frames: the baked effects before the shadow, then the variant's effect, then the shadow (unless the variant is a silhouette, or `shadow: false`);
4. variant animations whose variant or source is gone removed; `base/` removed once the asset has no effects.

- **Outline:** outer (default; the dilated alpha drawn under the sprite, `width` px, a diamond without `corners`, a square with) or `inner` (the sprite's own edge pixels recoloured). Pixels pushed past the canvas edge are counted and reported by normalise.
- **Drop shadow:** `ellipse` (default) is centred on the pivot column with its middle on the baseline. Unless given, its width is the sprite's median width over the default animation and its height a third of that (at least 3). If there's no room under the baseline, it's raised until its bottom is the canvas's last row. `offset` is the sprite's silhouette shifted.
- **Hit flash:** RGB tinted toward `colour` by `strength`, alpha kept. **Silhouette:** flat `colour`, alpha × `opacity`.
- **Palette swap:** `map` from → to; with `tolerance` (redmean distance) nearby shades match too and keep their offset from the matched colour, so shading survives. Then `hue` (degrees), `saturation` (×) and `lightness` (+) apply to every visible pixel.
- **Pixel art** stays hard-edged: outline alpha is thresholded, and partial opacity is solid at ≥ 0.75, a checkerboard from 0.25, and nothing below. A Bayer dither was tried first, but at 35% it leaves empty columns that split the shadow into islands, which QA reports as strays; a checkerboard stays 8-connected.
- Walk QA and collision shapes read `base/` when it exists (a ground shadow below the feet would otherwise move the "lowest row"); `qa_report`'s frame checks (edges, soft alpha, strays) read the final frames. Variant animations are skipped by walk QA.

### Collision shapes (`collision_shape`)

The union of visible pixels (alpha > 64) over the chosen animations (default: the default animation) and directions (default: all) of the pre-effect frames, so it doesn't move with direction:

- `box`: its bounds. `feet`: the bottom `feet` share (default 0.25) of the bounds, as wide as the pixels in that band (the default for characters in three-quarter and top-down projections, where movement collides at the feet). `circle`: centred on the bounds, radius the mean of half the width and half the height. `polygon`: convex hull of the pixel corners, reduced to `maxPoints` (default 8) by dropping the vertex that loses the least area.
- `inset` shrinks rects and circles (forgiving hitboxes). `set` stores a shape given by hand.

### Tilesets (`src/core/tiles.ts`)

- **Wang names:** a pure tile is named after its terrain (`water`); a mixed one `<lower>-<upper>-<code>`, one digit per corner in NW NE SW SE order, 0 = lower, 1 = upper, 2 = the third terrain of a cliff set (`water-sand-0011`: sand along the bottom). Cliff sets have several tiles per pattern; repeats get `-2`, `-3`.
- **Normalising** uses `align: 'none'`: frames are scaled by `workingScale` and placed at the top-left, never re-centred, since a tile's edges must stay where they were drawn. `fitForAsset` scales provider images to cover the cell (cropping the longer side) instead of trimming and padding them.
- **QA** skips the edge, stray and mirror checks (tiles touch their edges and textures are speckled) and checks seams instead. A pure tile must tile with itself, right edge → left and bottom → top. Two Wang tiles that share corners (A's NE/SE = B's NW/SW, or A's SW/SE = B's NW/NE) must meet without a jump. An edge is a seam when its mean RGB difference is over 12 and over 2.5× the tiles' own texture (the median difference between neighbouring columns and rows inside them).
- **Contact sheets** show tiles eight to a row, captioned with their names.

### Cut-outs (`src/core/cutout.ts`, `web/cutout-runtime.js`)

From each direction's normalised still (the frames before effects, so a baked shadow doesn't travel with a limb), with the rest joints lifted from raw pixels onto the canvas by `workingScale` and the shift normalising applied:

1. **Depth order.** Limbs are near, far or level with the body: by the provider's draw order (lower is nearer; live, left at −4 and right at 0 facing west), or by the facing when joints have none. Facing the camera or away, both sides count as level, whatever small difference the provider reports: trusting it lost an arm on the goblin. Back to front: far leg, far arm, level legs, trunk, level arms, near leg, near arm, head.
2. **Who owns each pixel.** Parts in front of the trunk take what lies within their width of the bone (a capsule with a flat start, so a head doesn't take the chest), then the trunk takes the hull of its shoulders and hips, then anything left goes to the nearest bone. The trunk is the unsided bone with the most children.
3. **Trunk width.** Seen from the side, shoulders and hips lie on one line and the hull has no width, so it grows by how far the sprite reaches past it, measured across the spine. The growth stops level with the neck and hips: unbounded, it took the thighs. Live: without this the body was shared out among the limbs and tore when they moved.
4. **One piece.** A part keeps only its largest connected piece; other pieces go to the part they touch most. Otherwise a sliver of outline on the far side of the body trails after the limb.
5. **Overlap and underpaint.** A part keeps the pixels within `overlap` px of its joints (default canvas height / 32), so a bent limb leaves no gap, and fills what nearer parts hid with its own nearest colours, so a swinging limb leaves no hole.
6. **Hidden limbs.** A limb wholly behind the body has no pixels, but it must still swing out in a walk. It borrows the other side's limb, 28% darker, lying exactly under it at rest so the still doesn't change. `export_cutout` says when it does.
7. **Baking.** A bone's move is its start, its angle, and how far it stretches along itself. `samples` (2) stops per motion frame, unwrapped so a limb never turns the long way round, thinned where a stop adds nothing (0.02 px, 0.002 rad, 0.003 scale). Options are `{ _default: { mode: 'auto', repeat, repeats: 0, duration, interpolationFunction: 'linear' }, '<bone>.x': { initialValue, targetValue, stops }, … }`.

**Self-check:** at rest the parts must compose back into the still; over 2% of pixels off warns. `drawPart` draws as the runtime does, for the review sheet (parts in colours, rest, first motion), and a test checks it against a recording canvas context.

**`CutoutSprite`:** `direction`, `play(name?)`, `update(dt)`, `draw(context, position, scale)`. Turning keeps the motion's place. A flipped direction plays its source, mirrored about the middle of the origin's pixel column as mirrored frames are. Checked in a browser against the real package: values match the baked stops exactly over several loops.

**Limits, seen live:** a good fit for larger sprites and painted styles. On 64 px pixel art, rotating 1 px outlines breaks them up (goblin `w`), and a limb drawn flat across the body can only be cut as well as its joints are placed, so `human_pose` is the repair. A long coat or cape goes with the legs. Effects aren't on the parts; a game draws its own shadow. The cut comes from one still, so what it never showed is invented: the far arm, and underpaint.

### Normal maps (`src/image/normals.ts`, `src/core/normals.ts`)

The height of a pixel is a quarter-circle `bevel` px in from the outline (two-pass chamfer distance), plus `detail` × brightness × `bevel`. The normal is the Sobel slope of that height × `strength`, green up unless `flipY`, transparent where the frame is, in the flat colour (128, 128, 255). Past a transparent pixel the height is 0, so outlines round off; past the image edge it's the pixel's own, so they don't read as a cliff.

- Built from the frames before effects: an outline or shadow isn't part of the form.
- Built from each frame, flips included. Flipping a normal map's image would leave its slopes facing the wrong way.
- Rebuilt by every `normalise_frames`. Variant animations aren't stored; export uses their source's normals, because their shapes match.
- Painted light is read as shape, by design of the method: lower `detail` for strongly lit art.

**`method: 'depth'`** adds a depth image: the height becomes quarter-circle × (`bevel` + `relief` × depth) + detail, with depth scaled to 0–1 across the sprite's own pixels, since a model's depth is only relative within an image. The profile eases it to nothing at the outline, or the edge of a sprite standing near the camera would read as a cliff. By default `bevel` is an eighth of the sprite's longer side, `relief` half of it, and `detail` 0.25.

- **Why it's worth paying for.** Compared under the same lights on three real sprites, the bevel gives everything one rounded pillow. With depth a chest's lid, front and side are separate planes, a table's legs stand apart from its top, and a 64 px character has a head, shoulders and arms.
- **What's sent:** the pre-effect frame on grey (`#808080`), scaled up by a whole number to at least 518 px, the size the model works at. `Large` model size.
- **Normalising stays free.** `normal_map` buys what's missing; `depth/<sha256 of the frame>.png` keeps it, so frames that come out of a normalise unchanged keep their depth, repeats cost nothing, and a stopped or capped run carries on from where it was. A frame with no depth uses the bevel, and `normalise_frames` says how many, rather than spending money by itself. `animations` limits what's bought.
- **Flips cost nothing.** A flipped direction reads its source's depth, flipped about the pivot, and builds its normals from that, so its slopes face the right way.

### Pixelate (`src/image/pixelate.ts`, `src/core/pixelate.ts`)

A recipe on the asset, applied by every `normalise_frames` after the frames are placed on the canvas and before palette enforcement, mirroring and effects, so `raw/` and `sources/` stay as drawn and `remove: true` brings the painted frames back.

1. **Cells.** Each `pixelSize` × `pixelSize` cell becomes one opaque colour, or nothing if the frame covers under half of it. Its colour is the alpha-weighted mean of the pixels within 48 (summed RGB difference) of its most common shade. Compared on the live painted `hero` at 2, 3 and 4 px cells, a plain mean turned the dark outlines to mud, and this kept them.
2. **The grid** has cell edges on `pivot.x` and just below `baselineY`, so a sprite's feet end on a cell's last row. Tiles use the corner, so neighbours still meet. Flipped directions are the flipped result, so their grid sits a pixel off the canvas grid, which doesn't show on the live walk.
3. **Colours** snap to the style guide's palette whatever `palette.enforce` says, since the tool is asked for. Without one, `colours` (default 32) by median cut over all `raw/` frames, stored on the record: taken from each normalise instead, one animation's frames would shift the colours of the others. Calling `pixelate` again takes a new one.

The canvas never changes, because everything else (pivot, baseline, attachment points, collision, rest poses) is in canvas pixels. A real smaller canvas is a smaller asset. The default `pixelSize` aims for about 64 cells across. Anything drawing a frame asks `project.isPixelArt(asset)` rather than the style's `render`, so a pixelated asset in a painted game gets nearest-neighbour previews, hard-edged effects and QA's soft alpha check.

### Measuring a reference (`src/image/analyse.ts`)

`measureImage` works out what `style_guide_derive` applies:

- **Pixel size.** In art scaled up by n, every colour change falls on a grid n px apart. For each column (then row), it sums the squared changes above 24 in any channel, so a real edge outweighs the ringing JPEG leaves beside it. The size on an axis is the widest n where one phase holds at least 92% of that total, and the result is the two axes' common factor. Needs changes at 8 positions or more: a plain rectangle has two, and fits any grid. Scaled art has to be a whole multiple, so 2.5× or a resampled screenshot has no grid.
- **Pixel art** is a grid wider than 1, or at most 128 exact colours with at most 2% soft alpha, which is art drawn at its own size.
- **Checked on real images:** a 768×800 Ludo render (97,133 colours) and 64 px painted frames (694 and 1,366) are smooth. A 92 px PixelLab frame (32 colours) is pixel art at its own size, and at ×3 and ×5 reads as exactly 3 and 5. The same frame stretched to 1024 px (not a whole multiple) and saved as JPEG reads as smooth, which is why Claude still looks at the images.

### Contact sheet (`src/image/sheet.ts`)

- The sheet has one row per animation × direction. Single-frame animations are packed into one row, captioned by direction.
- Frames are drawn at an integer scale over a checkerboard (nearest-neighbour for pixel art, lanczos for painted and 3D styles, as are preview GIFs, the preview page and the web app), with the pivot shown as a blue cross and the baseline as a red line.
- MCP tools return it as an `image` content block, so Claude can review its own work.

---

## 8. Export (as built, checked against the package sources)

### What gets written

| Package | Output | Notes from the source |
| --- | --- | --- |
| `texture-atlas` | `TextureAtlasOptions`, `relative: true`. One cell is the asset canvas, there is one row per animation × direction (rows in the order of `asset.animations`, then `asset.directions`), and `repeat = frameCount` with `repeatNameFormat: '{name}-{n}'` | The processor names regions `<atlasName>_<region>`. Repeats are 1-based. `cellMargin` (relative mode) is not used. `relative: false` takes pixel regions, used for cut-out parts; `width` and `height` must still be above 0. |
| `content-manager` | A content list fragment: `image` → `json` atlas (`textureAtlas` processor, arg = sheet name) → `json` sprite (`sprite` processor) | Processors run item by item **in list order**, so the atlas must come before the sprite. |
| `sprite` | `SpriteOptionsData`: `size`, `origin` = pivot, `directions`, `defaultDirection`, `defaultAnimation`, `animations[anim][dir] = { name, frameCount, frameRate, mode, imageNames, layerImageNames?: { normals }, attachmentPointKeyframes? }`, `attachmentPoints` | There is no flip support, so mirrored directions are baked into the sheet. `isSpriteOptionsData` validates the shape. Missing directions fall back to `'*'` or the first available. |
| (collision) | `<id>-collision`: a `json` item with no processor, `{ type, … }` relative to the sprite's origin (the pivot), after the sprite item. The preview draws it. | `sprite` has no collision field; `isSpriteOptionsData` would accept an extra key, but `Sprite` ignores it, so a separate item is clearer. The game reads it with `ContentManager.get('<id>-collision')`. |
| `tile-map` | For a tileset: a compact sheet (⌈√n⌉ columns), a texture-atlas with one region per tile (`<tile>`, or `<tile>-<n>` for each frame of an animated tile), then `<id>-tilemap`: `TileMapOptionsData` `{ tileSize, clampPositionToBounds: false, layers: [{ name: <id>, alignment, tiles: [{ name, imageName: '<id>-atlas_<region>', …fields, corners? }], data }] }` with the `tileMap` processor. `data` is a demo: an autotiled island for a complete two-terrain Wang set, else every tile once. For Wang sets, `<id>-autotile` (plain JSON): `{ type: 'wang-corner', layer, order: [NW, NE, SW, SE], terrains, tiles: { "water\|water\|sand\|sand": [index…] } }`, indexes into the layer's tiles. | Tile definitions live per layer; the processor swaps each `imageName` for the image already in content (so the atlas item comes first) and decodes RLE `data` only with its `decompressData` option (not used: `data` is a plain 2D array, `-1` = empty). Custom fields feed `getLayerRectangles`. `TileMap` has no animated tiles. `tileSize` is one number (square cells); taller images use the layer's `alignment`. Checked: the exported item loads through content-manager → texture-atlas → tile-map and `TileMap` draws the demo (in a browser, with the real packages). |
| `animation` | For a cut-out: `<id>-cutout-sheet` (image), `<id>-cutout-atlas` (`textureAtlas`, absolute regions `<dir>_<bone>`), then `<id>-cutout`, plain JSON: `{ type: 'atelier-cutout', version, size, origin, directions: { <dir>: { parts: [{ bone, image, offset, joint, angle }] } \| { mirror } }, animations: { <name>: { duration, mode, contacts, frames, directions: { <dir>: <MultiAnimation options> } } } }`, parts back to front, positions relative to the origin. | `new MultiAnimation(options)` takes them as they are. `repeat` is `'loop'` or `'once'`; `mode: 'auto'` starts on construction. Stops are linear between samples. `MultiAnimation` has a `progress` setter but no getter, so `CutoutSprite` keeps its own time. The `clamp` default only limits progress. Checked in a browser, then in a webpack game. |
| (normals) | `<id>-normals-sheet` and `<id>-normals-atlas`, the colour sheet's cells exactly: same atlas options, so `<id>-normals-atlas_<anim>_<dir>-<n>` matches the frame. Both come before the sprite, whose frames name them as their `normals` layer (`layerImageNames`). | `sprite` 1.5 (published 31 Oct 2026, checked in its tarball) resolves `layerImageNames` like `imageNames` (a missing image throws, so the atlas must be loaded first) and returns the current frame's with `getImage('normals')`; it doesn't draw them, so a game lights frames itself. Older versions ignore the key. `attachmentPointKeyframes` are `{ <point>: [{ frame, offset }] }`, offsets from the origin, and step: the latest keyframe at or before the frame applies, and only to points listed in `attachmentPoints`. |

### Names

| Item | Pattern |
| --- | --- |
| Sheet | `<id>-sheet` |
| Atlas | `<id>-atlas` |
| Sprite | `<id>-sprite` |
| Collision | `<id>-collision` |
| Tile map (tilesets) | `<id>-tilemap`, layer `<id>` |
| Tile image (tilesets) | `<id>-atlas_<tile>` |
| Autotile lookup (Wang tilesets) | `<id>-autotile` |
| Normals | `<id>-normals-sheet`, `<id>-normals-atlas` |
| Cut-out | `<id>-cutout-sheet`, `<id>-cutout-atlas`, `<id>-cutout` |
| Cut-out part | `<id>-cutout-atlas_<dir>_<bone>` |
| Frame | `<id>-atlas_<anim>_<dir>-<n>` |
| Single-frame region | `<id>-atlas_<anim>_<dir>` |

### Preview

`exports/<id>/<id>.preview.html` loads the same content list (with the image path made local) through the real packages, and plays every animation × direction with scale, pivot/baseline and play controls. Scripts are looked up in this order:

1. the game's `node_modules/@basementuniverse/*/build/index.js`
2. `$ATELIER_GAME_COMPONENTS/<pkg>/build/index.js`
3. unpkg

It sets `window.__atelierPreview = { ok, sprites, error }` for headless checks.

With a cut-out, the page also loads `animation` and inlines `CutoutSprite`, and a second canvas plays every motion × direction (`window.__atelierPreview.cutouts`).

**Verified:** a dummy 8-direction, 2-animation asset exported this way loads and plays in headless Chromium with the published `content-manager`, `texture-atlas` and `sprite` packages (16 sprites, no console errors). On 1 Nov 2026 a copy of `template-game` built with webpack loaded a merged content list unedited, and played a PixelLab character and its cut-out, a Ludo character, and an OpenAI prop at 60 fps with no console errors.

---

## 9. Providers

The adapters were built from the providers' OpenAPI specs (fetched 24 Oct 2026) and tested against fakes. PixelLab, Ludo and OpenAI have since run live; Replicate has only got as far as its billing check. `test/fixtures/` keeps real responses, with images cut down.

### 9.1 PixelLab — live

- **Base URL:** `https://api.pixellab.ai/v2`, with `Authorization: Bearer <PIXELLAB_API_KEY>`.
- **Spec:** `https://api.pixellab.ai/v2/openapi.json` is now readable in full, and `llms.txt` lists the recommended endpoint for each task.
- **Images:** sent as `{ "type": "base64", "base64": "…", "format": "png" }`. Sizes are `{ width, height }`.
- **Enums:**
  - `view`: `side | low top-down | high top-down`
  - `outline`: `single color black outline | single color outline | selective outline | lineless`
  - `shading`: `flat | basic | medium | detailed | highly detailed` (each followed by "shading")
  - `detail`: `low detail | medium detail | high detail` on character endpoints; image endpoints spell the last one `highly detailed`
  - Directions are `south, south-west, west, north-west, north, north-east, east, south-east`.

**Endpoints used:**

| Endpoint | Used for |
| --- | --- |
| `POST /create-character-with-{4,8}-directions` | `{ description, image_size, mode?: standard\|pro, async_mode: true, outline?, shading?, detail?, view?, seed?, template_id?, color_image?, force_colors? }`. Returns `{ character_id, background_job_id, usage }`. Atelier picks 4 or 8 by whether any non-mirrored direction is diagonal. `image_size` is the **character's** size (16–128), not the canvas: see below. |
| `POST /create-character-v3` | `generate_character` with `references` in standard mode: `{ description, reference_image (south-facing sprite, shrunk to ≤256 px, nearest), n_directions: 4\|8, image_size (advisory), view?, template_id?, seed?, no_background: true }`. The v3 model rotates the sprite itself; costs ⌈w·h·8 / 65536⌉ generations. Returns `{ character_id, background_job_id, usage }` like the endpoint above, and the character can be animated. |
| `POST /create-character-pro` | Phase 21: `generate_character { styleFrom }` sends `style_character_id` (another asset's PixelLab character, 8 directions; always pro), `method: create_with_style` (or `create_from_concept` with a reference), and an `image_size` grown to 1.1× / 1.05× its figure (measured on its rotations in `sources/`). Also `generate_character` in `characterMode: pro` with a style reference or `references`: `{ description, image_size (32–168), method: create_from_concept (with references: concept_image ≤1024 px) \| create_with_style, reference_image? (the first style reference, ≤168 px), view?, template_id?, seed?, no_background: true }`. 8 directions, 10–25 generations. Without any reference image, pro characters still use `/create-character-with-{4,8}-directions` with `mode: pro`. |
| `POST /animate-character` | `{ character_id, mode: 'v3' \| 'template', action_description?, template_animation_id?, frame_count? (v3: even, 4–16), keep_first_frame: false, directions?, animation_name?, animation_group_id?, async_mode: true, seed? }`. Returns `{ background_job_ids[], directions[], animation_group_id }`, one job per direction. |
| `GET /background-jobs/{id}` | Polled every 4 s, one job at a time. Statuses are `processing \| completed \| failed`; `usage` and `last_response` (untyped in the spec). |
| `DELETE /background-jobs/{id}` | `job_cancel`. |
| `GET /characters/{id}` | **Documented fallback:** `rotation_urls` keyed by direction, and `animations[].directions[].frames` URLs, grouped by `animation_group_id`. Used when a job's `last_response` has no images. |
| `GET /characters/{id}/zip` | Last-resort fallback for rotations. Retries on 423. |
| `POST /create-image-pixflux` | `generate_image` (synchronous, 16–400 px, `no_background`). |
| `POST /generate-image-v2` | `generate_image` with `imageModel: pro`, a style reference, `references` or a palette (background job, up to 792×688). `style_image` is the first style reference, with `style_options` copying outline, detail, shading and (when no palette is enforced) its colours; `reference_images` are up to 4 subject references; `target_palette` the enforced palette. |
| `POST /edit-image` | `edit_image` (background job; no mask). |
| `POST /remove-background` | `remove_background` (synchronous). |
| `POST /generate-8-rotations-v3` | `generate_rotation` (background job, from one frame). |
| `POST /create-tileset` | `generate_tileset` (top-down): `{ lower_description, upper_description, transition_description, lower/upper/transition_reference_image? (from lowerReference / upperReference / transitionReference), tile_size: { width, height } (16/32; 64 with mode pro), transition_size, mode: standard\|pro, shape_style? (standard), view? and target_palette? (pro), shading, detail, seed }` → `{ background_job_id, tileset_id, usage }`. 16 Wang corner tiles (25 for `transition_size` 1, cliffs). |
| `POST /create-tileset-sidescroller` | `generate_tileset` (side view): `{ lower_description, transition_description, lower/transition_reference_image?, tile_size (16/32), transition_size, outline, shading, detail, color_image, seed }`. |
| `GET /tilesets/{id}` | The finished set (top-down or sidescroller): `{ tileset: { tiles: [{ id, name, image (base64), corners: { NW, NE, SW, SE: lower\|upper\|transition }, pattern_4x4, original_position }] } }`. Read when the job's payload has no tiles. |
| `POST /estimate-skeleton` | `skeleton_estimate`: `{ image }` (up to 256×256) → `{ keypoints: [{ x, y, label, z_index }], usage }`, x and y as fractions of the image sent. Synchronous, 0.1 generations; a fully transparent image gets a 422 before charging. Labels and scale are parsed defensively. |
| `POST /animate-with-skeleton-v3` | `animate_from_skeleton` (beta): `{ description, action, direction, view?, first_frame, first_frame_keypoints, keypoints: [frame][joint], template_id?, seed?, no_background: true }` → `{ background_job_id, usage }`. All 18 joints every frame, x and y as fractions, 3–15 frames, up to 256×256; `depth` is left out so it comes from `template_id`'s standing pose (`mannequin`, or `bear`/`cat`/`dog`/`horse`/`lion` for quadrupeds). `last_response.images` holds exactly one frame per skeleton, the size of `first_frame`, without the reference frame. Priced by generation time: 3 frames 2 generations, 8 frames 3, 15 frames 4. Documented as 3–5 minutes; 136 s for 8 frames in the one live run. |
| `POST /generate-with-style-v2` | Phase 21: `generate_image` / `generate_variations { styleFrom }`: `{ description, style_images: [{ image, width, height }] (1–4), style_description?, seed?, no_background: true, target_palette? }` → `{ background_job_id }`. The output is square, as wide as the largest style image is long, and how many come back follows that size (`styleImageCount`: 16–32 px 64, 33–35 49, 36–41 36, 42–50 25, 51–64 16, 65–84 9, 85 16, 86–170 4, else 1). Atelier frames each style still (up to 4 of the source's directions, the front first) in a square of the canvas's longer side at its own pixels, cropped round the figure's middle or padded, so the images come back at the canvas's size. Always candidates. |
| `GET /balance` | `{ credits: { usd }, subscription: { status, plan, generations, total } }`. |

**Behaviour:**

- **Prompts:** descriptions put the subject first, then `Style: <promptPrefix>`, then `Avoid: …` (QA: with the style first, "a steampunk dwarven battle mage" came back as a slim gunslinger in a cowboy hat, twice). v3 action prompts describe only the motion: the character already carries the style.
- **Balance:** `subscription.generations` is what's left of `subscription.total` (seen live: 22 of 40 after 18 used). It becomes a `generations` meter; `credits.usd` becomes a `usd` meter when it's above 0.
- **Seen live (character size):** the spec describes `image_size` as the "requested character size"; standard mode expands the canvas around it. Asking for 64 gave 92×92 rotations and 96×96 animation frames with a 65–69 px character, so requesting the canvas size always overflowed the canvas. Atelier now asks for `characterFill` (default 0.85) × the height above the baseline × `workingScale`, clamped to 16–128 (with a warning when it has to cap).
- v3 animations are requested with `keep_first_frame: false`, so exactly `frame_count` frames come back. If `frame_count + 1` arrive anyway, the first is dropped unless `keepFirstFrame` is set.
- **Seen live (concurrency):** the account's tier caps concurrent background jobs (1 on the free tier, "Tier 0"). A request made while a job is running gets HTTP 429 (`Maximum 1 concurrent background jobs allowed (Tier 0)…`), and a v3 request for several directions only starts as many as fit (the response's `directions[]` lists just those). So Atelier animates v3 one direction at a time, each as its own op (recorded before it is waited on): it sends a direction, waits for its job to finish, then sends the next. The first request starts the `animation_group_id` and the rest pass it to join the same animation; redoing directions later joins the group the asset already has (`provider.pixellab.animationGroups`). Joining is unverified live: if it is refused with a 4xx other than 429, that direction is re-sent on its own and its group becomes the asset's; after a network error it is not re-sent, since the first request may have started a job). A 429 is retried with backoff (`pollInterval`, doubling, capped at 30 s) until the call's `timeoutSec`; directions not sent by then are listed in a warning to re-run with `directions`. `timeoutSec` covers the whole sequence, so allow about 2 minutes per direction. Template mode still sends every direction in one request (its behaviour on the free tier is untested).
- **Seen live (v3):** a finished job's `last_response` is `{ direction, frame_count, images[], storage_urls: { frames[] } }`. `images` holds the reference frame followed by the generated frames, even with `keep_first_frame: false`; `storage_urls.frames` holds the generated frames again as URLs. Atelier uses `images` (dropping the reference frame) and only falls back to the storage URLs when there are no inline images.
- **Skeleton animation** sends every direction at once, as its own op. Unlike `animate_from_prompt` there is no animation group to join, so an account with several job slots runs them side by side; on a single slot a direction gets 429 until the job before it finishes, and is retried with backoff until `timeoutSec` (default 600 s, so about two directions on the free tier). Finished jobs are collected while waiting. Directions not sent by then are listed to re-run.
- **Seen live (skeleton, 1 Nov 2026):** one run, `hero` facing west (a 92×92 frame), `walk-8`: 0.1 + 3 generations as documented, in 136 s. `/estimate-skeleton` returned all 18 labels as fractions, on the body even through a long coat, with left as the near side; `z_index` can be fractional (−3.5), so it is rounded for v3. v3's submit response has `usage: null`; the cost arrives as `usage` on the finished job (and `billing_usage` in `last_response`). `last_response` is `{ seed, type: 'done', images: [{ type, base64, width, height }], status: 'initializing', progress, billing_usage, generation_id, … }`: its `status` stays `initializing`, so only the job's own status counts. It returned exactly 8 frames at 92×92 with no reference frame. The frames follow the skeleton closely and keep the character: every pixel is in the still's colours and the design holds. `qa_report`: contacts at 0 px drift, loop seam fine, silhouette area 15.3%.
- **Seen live (the gate, 1 Nov 2026):** `hero` and a PixelLab `chibi` goblin, 4-way, `s w n` each: 0.6 + 18 generations, exactly as documented. A Tier 1 account ran all six directions side by side with no 429s, in 109–130 s. All eight live estimates had 18 joints on the body, including the back views, with left and right the right way round; the nose is placed on the head when it can't be seen. Every frame followed its skeleton (18 of 18 joints within 2 px of the sprite, a weak test but a consistent one), and the goblin kept its proportions on the shared walk. Two things to know:
  - **`/estimate-skeleton` can fail transiently:** one call got HTTP 500 (`INTERNAL ASSERT FAILED`, a PyTorch GPU fault) and wasn't charged; the retry worked. `skeleton_estimate` keeps the directions it got and names the rest to re-run. It doesn't retry by itself, because a POST that reached the server is never resent automatically.
  - **v3 flattens small steps:** the first `walk-8` had its shortest steps at frames 4→5 and 8→1, about half the typical limb travel, and `hero` facing `s` held at 8→1 on two seeds. The template's phases were then spaced for even travel (its smallest step went from 0.47–0.57 of the median to at least 0.73), and on the redraw all seven seams were clean (ratios 0.5–1.9). Holds can still happen by chance: `hero` `n` held at frames 5→6 on two of its four draws, and a new seed cleared it.
  - **A few fringe pixels can survive:** `hero` `w` frame 8 has some grey pixels against the boot. They're attached to the sprite, so `clean_strays` and QA don't see them.
- An animation warns when a requested direction gets no job or no frames, or when a direction's frame count isn't the one asked for.
- Job ids are found under `background_job_id`, `job_id`, `background_job_ids[]`, `job_ids[]` or `jobs[].{id|job_id|background_job_id}`, and paired with `directions[]` by index.
- Images in job payloads are found anywhere in the JSON: base64 objects, data URLs, or plain `https://…png` strings.

- **Seen live (tileset, 1 Nov 2026):** `beach`, 16 px, water and sand: 1 generation, 61 s, 16 tiles, QA pass with no seams. The job's payload has no tiles, so `GET /tilesets/{id}` is what's read. It returns `{ usage, tileset: { total_tiles, tile_size, terrain_types, tiles: [{ id, name: 'wang_13', image: { type, base64, format }, corners: { NW, NE, SW, SE }, pattern_4x4, original_position }] }, metadata }`. Requested in standard mode, the view came back as `high top-down`.

**Still unknown until a live run covers them:**

1. The shape of a finished job's `last_response` for characters and rotations. If it holds no images, the `GET /characters/{id}` fallback covers characters and animations. Rotations from `/generate-8-rotations-v3` without direction keys are assigned in the order south, south-east, east, …, south-west, with a warning.
2. Characters from `/create-character-v3` and `/create-character-pro`: the spec says they're stored "in the same system" as template characters, so the same job / `GET /characters/{id}` import is used. Check the rotations' size (v3 stores a square of the reference's size; pro may grow to 256) and whether `GET /characters/{id}` lists them the same way. Reference sizes for tileset terrain images aren't documented; they're sent as given.
3. **Skeleton endpoints, still unseen after the live runs (no margin was needed in any of them):** whether frames keep the sprite's position in a padded frame, diagonals, runs and custom motions, and non-humanoid `template_id`s.
4. Sidescroller tilesets: what `corners` their tiles carry. Without corners, tiles are named from PixelLab's `name`.

**Seen live (Phase 21, 27 Nov 2026), 60 generations in all:**

- **`style_character_id`:** a goblin in the pixel hero's style, 10 generations, about 2 minutes: the hero's browns, brass, outline and pixel size in all 8 directions, each the right way round. The first try at 64 px failed the job at once, free (`usage.usd: 0`): "The selected style character is 34x68 cropped to content, but the requested output size is 64x64". So the size grows to fit the figure, with some room, since our stills measured it at 30×68. The job's `last_response.images` is a plain list in `uploaded_directions`' order (south, south-east, east, … south-west) and again as `quantized_images` (the same pixels); `GET /characters/{id}`'s `rotation_urls` are read, as for any pro character.
- **`/generate-with-style-v2`:** an 80 px still gave nine 80×80 barrels for 15 generations in about 3 minutes, in the hero's style; through the tool, a 40 px prop canvas gave 36 at 40 px, also 15. `images` and `quantized_images` are identical (36 colours, no partial alpha), so `quantized_images` is skipped.
- **`/create-1-direction-object`:** `style_images` (the 80 px still) gave 4 candidates at 92 px for 10 generations, `status: review` (`frame_urls`, to be kept with `select-frames`), also in the style. Not built: style-v2 returns more for the price and at exactly the canvas's size; the object endpoints' own strengths (an object kept in PixelLab, 8-direction objects and expansions, `item_descriptions` for a pack of different props) aren't needed yet.

**Not used yet:** the object endpoints (`/create-1-direction-object`, `/create-8-direction-object`, expansions; tried above), `/animate-with-skeleton` (the older model: exactly 3 frames per call, square sizes only; v3 replaces it), object endpoints, `/create-isometric-tile`, `/reduce-colors` (we quantise locally), `/estimate-custom-skeleton` (a rig of any shape from a sprite; Phase 18 fits its own quadruped instead). Since built: `/create-tiles-pro` (Phase 17), `/image-to-pixelart` (Phase 14), `/interpolation-v2` and `/animate-with-skeleton-v3`'s custom `rig` (Phase 18).

**Prompting notes** from a community CLI's experiments:

- Describe concrete pose beats (anticipation, strike, follow-through, recovery).
- Use 12–16 frames for attacks.
- Avoid "slash", "impact" and "energy" if no VFX are wanted.
- Write explicit "no …" clauses.

### 9.2 Ludo.ai — live

- **Base URL:** `https://api.ludo.ai/api`, with `Authorization: ApiKey <LUDO_API_KEY>`. The OpenAPI spec's security scheme confirms `Authorization`.
- **Spec:** `https://api.ludo.ai/api-documentation/openapi.json`. `llms.txt` is at `https://ludo.ai/llms.txt`.
- **Plans:** the API is included on Pro and Studio only. API calls always spend credits.
- **Jobs:** generation calls take `async: true` (the default) and return 202 with a PublicJob `{ id, task_type, status: queued|running|succeeded|failed|canceled, credits_charged, result?, error?, poll_after_ms? }`. `result` is the operation's synchronous response body. `DELETE /assets/jobs/{id}` cancels.
- **Seen live (rate limit):** status checks are limited to 150 requests per 5 minutes (`429 RATE_LIMITED` with `retry_after` seconds). Polling 5 jobs every 3 s hit it within 90 s. Atelier now checks jobs one at a time with long-polling (`GET /assets/jobs/{id}?wait=30`, which returns as soon as the job finishes), and on a 429 waits for `retry_after` instead of failing; if that outlasts the timeout, the job stays pending for `job_wait`.
- **Images in:** sent as `data:image/png;base64,…` strings, accepted live on `/assets/sprite/animate`, `/assets/sprite/rotate` and `/assets/image/remove-background`.
- **Images out:** URLs, downloaded straight away (they expire).

| Endpoint | Used for |
| --- | --- |
| `POST /assets/image` | `generate_image` / variations: `{ image_type, prompt, art_style, perspective, aspect_ratio, n }` → `ImageResult[]` (`url`) |
| `POST /assets/image/style` | the same, when there's a style image: `providerStyle.ludo.styleImage`, else the first style reference. `{ style_image, prompt, image_type, n ≤ 4 }`. Ludo takes no subject references for new images, so `references` is refused with a pointer to `import_frames` + `generate_rotation` / `edit_image`. |
| `POST /assets/image/edit` | `edit_image`: `{ image, prompt, mask? (white = change), reference_image?, n }` |
| `POST /assets/image/remove-background` | `{ image, crop: false, creative_edit: false }` (exact pixels) |
| `POST /assets/sprite/rotate` | `generate_rotation`: one job per direction, `{ image, camera_rotation, n: 1 }` → `RotateSpriteResult[]` |
| `POST /assets/sprite/animate` | `animate_from_prompt`: `{ motion_prompt, initial_image, loop, crop: false, frame_size: -9, frames ∈ {4,9,16,25,36,49,64}, model, duration?, image_type: 'sprite' }` → `SpriteResult { spritesheet_url, num_frames, num_cols, num_rows }` |
| `POST /assets/sprite/animate-keyframes` | `animate_from_keyframes`: adds `middle_image`, `final_image` |
| `POST /assets/sprite/transfer-motion` | `animate_transfer_motion`: `{ image, preset_id, direction, perspective, frames, frame_size: 0, crop: false, loop, model, duration }`, or `video` in place of the preset → the same `SpriteResult` |
| `GET /assets/sprite/animation-presets` | free: `motion_presets`. `{ animations: [{ id, name, category, description, duration, preview_url }], perspectives, directions }`. 641 presets in 34 categories on 1 Nov 2026. |
| `POST /assets/3d-model` | `generate_rotation { method: 'proxy' }`: `{ image, model: 'prop' \| 'hero', back_image? (prop only) }` → `{ model_url, snapshots[4], rigged }`. The image is the front view, converted as it is. |
| `POST /assets/3d-model/image` | the same, with `proxy.redraw`: `{ image }` → one `{ url }`, a redraw as a 3D render, off by default (see below) |
| `POST /assets/sprite/directional-stills` | the same: `{ model (URL or `data:model/gltf-binary;base64,…`), directions, style_id, style_params?, perspective }` → `{ images: [{ direction, url, width, height, render_3d }] }`, in the order asked |
| `POST /assets/sprite/directional-preview` | free and synchronous: `proxy.preview`, and the facing check. One or two directions come back at 384 px, eight at 192 px. |
| `GET /assets/sprite/directional-styles` | free: checks a style id before anything is paid for |
| `POST /assets/sprite/edit` | Phase 21, `animate_edit`: `{ spritesheet_url, edit_mode: prompt \| outpaint \| fix_loop \| improve, prompt?, images? (≤5), model?, duration?, frames? }`. The URL must be a sheet of ours from the last 7 days. Prompt edits cost the model's rate × the length (hydra 3/s, griffin-hd a flat 10); the others 1 credit a second of the source's video. `improve` takes hydra sheets only. Ludo: edit the original, not an earlier edit (colours drift each pass). |
| `POST /assets/sprite/adjust` | Phase 21, `animate_edit { mode: 'adjust' }`: free, the same video cut again: `frames`, `frame_size` (-9, -1, 0, 32–384), `loop`, `crop`. 20 calls per 5 minutes. |
| `POST /assets/sprite/rotate-spritesheet` | Phase 21, `animate_edit { mode: 'rotate' }`: `{ spritesheet_url, image (the new view's first frame), final_image?, prompt?, model: hydra \| hydra-plus, duration?, frames?, crop: false, frame_size: 0 }`: the same motion and timing from another view. hydra 3 credits/s, at least 3 s. No True Size, so its frames are fitted like a transfer's. |
| `POST /assets/image/upscale` | Phase 21, `upscale_image`: `{ image }` → `{ url }`, up to 4× (about 3.1 MP at most) from a source under 3 MP and 2048 px. 0.5 credits. |
| `POST /assets/sprite/directional` | Phase 21, `animate_from_model { output: 'ludo' }`: `{ model (GLB, ≤30 MB), preset_id \| animation_url \| model_animation, mirror?, directions, style_id, style_params, perspective, num_frames (4–100), loop, keep_horizontal_travel: false }` → `{ sheets: [{ direction, spritesheet_url, num_frames, num_cols, num_rows, fps, render_3d, loop }] }`. 1 credit a direction. |
| `GET /assets/account` | balance: `{ credits: { available, plan_credits, used, extra, resets_at }, plan: { name, api_access }, billing_url }`. Seen live: `available = plan_credits − used + extra`, so the meter's total is `available + used`; `resets_at` is unix seconds. |

**Behaviour:**

- `frame_size: -9` ("True Size") with `crop: false` keeps every frame the size and position of the input still, so sheets line up with our canvas. Sheets are sliced by `num_cols` × `num_rows`, taking `num_frames` cells.
- `frames` is a maximum. The model decides the count from `duration`, so `animations.<name>.frames` is set from what comes back. Seen live: asking for 8 gave 9 (square grids), and Claude resampled to 8 with `animate_retime`, which risks a hitch at the loop. The tool descriptions now say to keep the count and change fps instead.
- **Seen live (rotation):** on 29 Oct the 45° views came out nearly front-facing (sw/se looked like a blurrier s), and the side view much slimmer than the front. That run sent the 64×64 canvas still, which explains the pixelation but only part of the rest. `generate_rotation` now sends Ludo the larger original behind the still (`largestSource`, shared with the proxy), and warns below 256 px when there's none. PixelLab keeps the exact still, because it draws at the size of the frame it's given. Two characters from large images on 1 Nov: results come back at the input's size (768 px, not 512) and are as crisp and painted as the source. The turn is less settled. The first dwarf's `sw` turned properly; the second's barely differed from a source that already stood slightly turned, though its `w` turned fully. The second's `w` also came out taller and slimmer than the squat source, so `/rotate` can still change the build.
- The animate model defaults to `forge-pixel` for pixel art and `forge` otherwise (1.5 credits/s). `hydra` is the most capable, at 3 credits/s with a 3 s minimum.
- **Camera rotation mapping (seen live, 1 Nov 2026):** s 0, sw −45, w −90, nw −135, n 180, ne 135, e 90, se 45, relative to the source direction. 90 turns the figure to face screen-right. The first mapping had this backwards, so painted `w`-side directions faced east, and their flipped `e` faced west, in anything generated before the fix: `generate_rotation` again, then redraw their animations.
- **Seen live (cost, 1 Nov 2026):** a painted character (image 0.5 + two rotations 1) 1.5 credits in 38 s; a 3-direction walk 13.5 credits in 215 s, 16 frames each, with `duration` 2.25–2.625; a rotation 0.5; a background removal 0.5, in 9 s. A finished animate job adds `video_url`, `duration`, `loop`, `out_of_frame` and `bad_loop`: all three walks came back `bad_loop: true`, which Atelier doesn't surface yet.
- **Tiles:** Ludo has no tileset endpoint. Single tiles come from `generate_image` on a tileset asset (`image_type: 'tile'`), with the prompt asking for a seamless, edge-to-edge tile and an opaque background; `qa_report` checks the seams.
- **Seen live (transfer motion, 1 Nov 2026):** `walk_heavy` on a painted dwarf, `forge`, asking 3 s and 16 frames, 6 credits a direction, about 75 s. Directions are the way the figure faces, as in Directional Sprites.
- **Seen live (transfer motion with a guide video, 22 Nov 2026):** `video` as an MP4 data URL (26–56 KB, 12–25 frames at 384 × 384) is taken, with `hydra`, 9 credits a direction at about 2 s. Without `duration` Ludo draws about 2 s and loops a shorter guide: a 1 s, 12-frame guide came back as two cycles in 16 frames, a 2.07 s one as one. So the guide's own length (rounded to Ludo's half seconds) is now sent, and a result warns when that isn't a whole number of cycles. Ludo keeps the still's pose unless prompted: a carry-walk from an arms-down still walked with the arms at the sides in every direction, while the prompt "both forearms held out in front at waist height as if carrying a box, hands empty" had kept them forward. Its sheets are WebP; they're saved as PNG under their `.png` names now.
  - The result is a real walk with a real stride, and it keeps a painted look far better than a proxy render. The front and the side both worked, the side from a rotated still only 128 px tall.
  - True Size isn't offered, because the image isn't the first frame, so cells are bigger than the canvas (464×624, 352×864) and vary by direction. `fitSequence` fits a sheet by one transform, scaled so its median frame is as tall as the still, which keeps the bob; `fitForAsset` on each cell would pulse.
  - **The length isn't what was asked:** 2.6 s for one direction and 1.2 s for two others, each with 16 frames. So fps comes from the response's `duration` (the median of an op's directions) unless it was given, and directions of one animation can differ in pace.
  - **It can fail without saying so.** The blocky side still left by the old rotation bug came back as a solid black silhouette (mean brightness 1.9, against 69 for the still), status `succeeded`, with a good motion. The same still with `W` kept its colour, and a clean still was fine, so the input seems to be the cause, on one sample. Import warns when a sheet comes back at under a quarter of its still's brightness.
  - `bad_loop` and `out_of_frame` now come through as warnings, for `animate_from_prompt` too.
  - Credits: 24.5 in all. Sending the larger original of a rotated still was fixed after this run, so it's tested offline only.
- **Wrapped in Phase 21:** spritesheet edit, adjust and rotate (`animate_edit`), upscale (`upscale_image`) and `/assets/sprite/directional` (`animate_from_model { output: 'ludo' }`). `/assets/3d-model/animate-preset` is `model_clip { preset }` (Phase 9) and `/assets/sprite/pose` `generate_pose` (Phase 18). Not wrapped: `/assets/sprite/audio`, `/assets/image/pixel-art` (convertToPixelArt, free: art that only looks pixelated onto a true grid, for ignis-pixel), video, tiles and audio.
- **Models renamed (spec and `/pricing`, 27 Nov 2026):** `forge` and `forge-pixel` are "LEGACY - scheduled for removal", replaced by `ignis` and `ignis-pixel` at the same 1.5 credits/s and lengths (1–5 s); `hydra-plus` and the others are legacy too. Atelier's defaults are now `ignis` (`ignis-pixel` for pixel art); old names are still accepted. `ignis` takes presets only and fails on a reference video, so a video still goes to hydra. Seen live: an `ignis` wave of 16 frames, 2.2 s, 4.5 credits.
- **Seen live (sheets, Phase 21, 27 Nov 2026), 27.1 credits in all:**
  - **adjust** re-cut the wave's 16 frames to 9 for nothing (no ledger entry); the result carries `frame_width`, `pixel_block`, `loop_score` and `loop_detected` as documented.
  - **rotate** turned the `s` wave to `w`, from the `w` still: the same wave seen side-on, 16 frames, 9.1 credits held (the balance moved less: Ludo refunds the unused hold). A rotation from the original sheet came back at the original's count next to a re-cut direction, so edits now ask for the animation's own count.
  - **upscale** made a 64 px still 256 px (4×) for 0.5, alpha kept; it adds texture of its own.
  - **output ludo:** the painted hero's `prop` model (4), rigged (1), walking `walk_forward` in `s`, `w`, `n` in `plain_3d`: 3 credits, real strides, each direction the right way round. The sheet spans the preset's 4 s, so 16 frames came back at 4 fps: Atelier now asks for about 10 frames a second of the preset.
- **Prices:** `GET /pricing` is free and needs no key: redraw 0.5, `prop` model 4, `hero` model 15, rig 1 (`rig: true` on the model adds 1), a still 0.5 per direction, a directional sheet 1 per direction, previews free. A credit is $0.05 on Pro ($50 for 1000) and $0.035 as a 1000-credit top-up.

**Directional Sprites, seen live (1 Nov 2026).** One painted character, the 768×800 dwarf from the Phase 1 gate, in a scratch project. It cost 38.5 credits all told, from 981.01 to 942.51:

| Run | Credits | Time |
| --- | --- | --- |
| Redraw, `prop` model, 4 stills in `painted` at `high` | 6.5 | 145 s |
| `prop` model from the painted image, 1 still | 4.5 | 172 s |
| `/assets/sprite/rotate`, 4 directions from a 512 px image | 2 | 36 s |
| 4 stills from the existing model | 2 | 13 s |
| `hero` model, 1 still | 15.5 | 171 s |
| `prop` model with a back image, 1 still | 4.5 | 111 s |
| Rig the `prop` model | 1 | 22 s |
| The final code: 1 `hero` still, 4 `prop` stills | 2.5 | |

Checking the rotation fix afterwards added 1.5 (a new 0.5 image, `sw` and `w` at 0.5 each, 17 s for one), making 40 and a balance of 941.01. Every price matched `/pricing`. So a 5-direction painted character costs 6 credits from a 0.5-credit image (prop model and 4 stills) against 2 with `/rotate`, and each later change of style or direction costs only the stills. Ludo's images are WebP, though `sources/` names them `.png`; `sharp` reads them, and Atelier re-encodes to PNG before sending one back.

What the run found:

- **Direction names:** the spec says they're "where the camera stands around a character facing S". Live, they're the way the figure faces on screen: `W` faces screen-left and `E` screen-right, as ours do, so `LUDO_VIEW` is the identity. Reading the spec literally would have swapped every side.
- **Models can come back turned.** All three `prop` models faced S. The `hero` model of the same picture came back a quarter-turn round, its front in the `W` view. One sample can't say whether that's a rule, so nothing is hard-coded: after a model is built, `measureYaw` renders S, W, N and E as free previews and compares each with the source on a 12×16 grid, each colour channel relative to its own mean because a render is brighter than a painting. The closest is the front; `proxy.model.yaw` keeps the answer and the views asked for are turned to match. Tested on the four real models: right every time. The margin between front and back was as low as 1.09, so below 1.05 it warns that it's guessing, and if previews fail it warns and assumes no turn.
- **The redraw changes the pose.** `/assets/3d-model/image` returned the character in an A-pose, arms out, and the stills inherit it: wrong for `stand`, and the width makes the shared scale small. The colours also got brighter. Modelling the painted image directly kept the real stance, so `proxy.redraw` is off by default. Whether a redraw helps a flat or pixel source is untested.
- **Camera:** `high` is nearly overhead, and `isometric` is steeper than a three-quarter sprite. `low` matches, so three-quarter games default to `low`, top-down to `high` and side to `horizon`.
- **Scale:** a set of stills shares one frame (815×734 or 639×935 here). Fitting each to the canvas alone would lose the scale they share, so a set is fitted with one scale (`sharedFitScale`). Their lowest pixels differ a little by direction at `low`, which `normalise_frames` evens out anyway.
- **The source:** the canvas still is often too small to model (a 64×64 still against its 768×800 original), so Atelier uses the larger original it was fitted from, found by fitting each one and comparing bytes, and warns below 256 px. `proxy.image` overrides that.
- **GLBs:** 6.6–7.3 MB. A base64 GLB is accepted (19 s against 8 s by URL in a preview). URLs are sent while they answer a `HEAD`; after that the file in `sources/` is. The URLs' lifetime is unknown.
- **`back_image`** is accepted, and the back then follows the picture instead of the invented backpack. It wants the same scale and pose, and the `/rotate` north view was close enough.

**Does a style keep the look?** Not fully, so proxy isn't the default. Judged against the source and `/rotate` output, side by side:

- **`painted` doesn't keep it.** Bold ink, bleached colours: dark teal goes bright cyan and brass goes pale, at all three ink settings tried. `render_3d`, `stylized_3d`, `cel_soft` and `cel_cartoon` repaint it the same way. They might suit a game built around them, but they don't preserve a painted character.
- **`plain_3d` keeps the colours best** and is the default style. It uses the model's own texture, and still reads as a smooth 3D figurine: the brushwork is gone, and brass is brighter than painted.
- **`hero` is closest in colour** (dark teal and copper), at the cost of a softer face and beard. It's worth 15 credits only for a character who matters.
- **`/assets/sprite/rotate` keeps the painted look best**, though it redraws details from view to view, and can change the build or barely turn a diagonal (above).
- **The proxy wins on agreement, by less than expected.** Measured as width ÷ height of the figure: the front and back of the `prop` model are 0.65 and 0.65, against 0.68 and 0.60 for the painted front and `/rotate`'s back, and `/rotate`'s figures also varied in height. But the side view barely differs, 0.46 against `/rotate`'s 0.43, and the proxy's includes a backpack that isn't in the source. So it doesn't cure the slim side view, and part of that is simply what a side view is. What it does give is details, floor and scale that hold in every direction, and a fixed model to come back to.
- **It invents what it can't see:** a backpack, on all of these models. A rendered direction next to the painted `s` also looks like a different medium, so naming the source in `directions` renders it too, for a set that matches.

So: keep `redraw` for painted art, and reach for `proxy` for `prerendered-3d` games, or when details must agree between directions and a 3D look is acceptable. Pixel styles weren't tried. Only one character was.

**Rotations and a walk from one model:** `/assets/sprite/directional` with a `preset_id` does give both, and this is the route for painted shared motions. The direct `prop` model rigged in 22 s for 1 credit (no A-pose needed), and a free preview of `walk_forward` retargeted properly in `SW` and `W`: 4 frames each, real strides. Sheets cost 1 credit per direction, so rig + 5 sheets is 6 credits on top of the model, with all the same looks and limits as the stills. The full sheets and their frame counts haven't been run.

### 9.3 OpenAI — live

- **API:** `POST /v1/images/generations` (JSON) and `POST /v1/images/edits` (multipart: `image[]`, `mask`), with `Authorization: Bearer <OPENAI_API_KEY>`. Calls are synchronous and return `data[].b64_json` plus token `usage`.
- **Models (Oct 2026):** `gpt-image-1` was shut down on 23 Oct 2026. The defaults are `gpt-image-2.5-flare` (generate) and `gpt-image-2.5-sunburst` (edit), both of which support `background: "transparent"`. `gpt-image-2` rejects transparency.
- **Sizes:** `1024x1024`, `1536x1024` or `1024x1536`, chosen by the canvas aspect ratio. The result is then fitted to the canvas.
- **References:** with style references or `references`, `generate_image` goes to `/images/edits` (the edit model) instead, with up to 4 subject references then up to 4 style references as `image[]`, and the prompt says which are which ("The first input image shows the subject… The last input image is a style reference: match its art style…, not its content"). Input images add image-input tokens to the cost.
- **Seen live (transparency, 1 Nov 2026):** `background: transparent` allows transparency but doesn't ask for it. For "a brass oil lantern… on its own" the model painted a dark backdrop, and every pixel came back between alpha 128 and 254. Adding a sentence asking for the subject alone, cut out, with no backdrop gave a clean cut-out (70% of pixels alpha 0) at the same price, so the client adds it to every transparent request. `qa_report` flags the failure either way.
- **Seen live (cost):** 1024×1024 at medium: 439 image tokens out, $0.013 an image, 12–15 s. `quality: medium` and the `background` value echo in the response. Token prices match the ledger as far as a run can show; the usage page hasn't been compared.
- **Masks:** Atelier's masks are white = change. OpenAI's are the image with alpha 0 where it may edit, so `edit_image` converts them.
- **Cost:** token prices per 1M (Standard tier): 2.5-flare / 2.5-sunburst / 2 are $5 text in, $8 image in, $30 image out; 1.5 is $32 out; 1-mini is $2 / $2.50 / $8. Before a call, the budget check uses a rough per-image estimate by quality (low $0.02 … high $0.19).
- Organisation verification is needed for GPT image models.
- **Balance:** API keys can't read the prepaid balance, and the `dashboard/billing` endpoints people suggest don't accept them. Atelier estimates it: `OPENAI_PREPAID_USD` (and `OPENAI_PREPAID_SINCE`) in `.env`, minus either the organisation's spend from the official Costs API (`GET /v1/organization/costs`, daily buckets, paged; needs `OPENAI_ADMIN_KEY`) or, without an admin key, the project's own ledger (which misses spend elsewhere). The meter is marked as an estimate.

### 9.4 Replicate — live

- **Base URL:** `https://api.replicate.com/v1`, with `Authorization: Bearer <REPLICATE_API_TOKEN>`.
- **Docs:** `https://replicate.com/docs/reference/http`; each model's input/output schema is on its `/api/schema` page. `qwen/qwen-image-layered` shows no version through the API (`latest_version` is null, `/versions` is a 404), so its schema can only be read there.
- **Predictions:** official models are run with `POST /models/{owner}/{name}/predictions { input }`; other models need a version, `POST /predictions { version, input }` (`providerStyle.replicate.*Model` as `owner/name:<version>`). The response is a prediction `{ id, model, version, status: starting|processing|succeeded|failed|canceled, input, output, error, logs, metrics, urls }`. `model` is the bare `owner/name`, even for a run by version, and the price lookup uses it. `Prefer: wait` is not used: every prediction is polled with `GET /predictions/{id}` (every 2 s). `POST /predictions/{id}/cancel` cancels. A prediction that is already finished in the create response is imported straight away.
- **Seen live (rate limit):** below $5 of credit, creating predictions is limited to 6 a minute with a burst of 1: HTTP 429, `{ "detail": "Request was throttled…", "retry_after": 6 }`. A 429 on a create started nothing, so `predict` waits `retry_after` and asks again, up to 6 times, which can't pay twice. Above $5 the documented limit is 600 a minute. It matters for anything done per frame: 24 depth frames took 286 s, nearly all of it waiting.
- **Images in:** data URLs (`data:image/png;base64,…`). The docs recommend URLs above 256 KB, but a 4.8 MB data URL (a 1536×1024 mockup) was accepted.
- **Images out:** URLs on `replicate.delivery`, downloaded straight away. API outputs are deleted after an hour (`data_removed`), so a prediction collected later than that fails with a message to run it again. URLs on `api.replicate.com` get the token.
- **Cost:** nothing in the response, so `REPLICATE_PRICES` prices each finished prediction. The budget pre-check uses the same table. List prices, checked 1 Nov 2026: qwen-image-layered $0.03 a run with `go_fast` ($0.07 without) + $0.01 per image; bria/remove-background $0.018 per image; depth-anything-v2 $0.00115 a second (0.6–1 s a frame, so about $0.001; the page's $0.0035 median is used before a run). `metrics.image_output_count` is the count used, because the model is billed for layers the safety filter then drops.
- **Balance:** no endpoint; `usage_balance` shows a note and the billing URL.

| Model | Used for | Input |
| --- | --- | --- |
| `qwen/qwen-image-layered` (official) | `decompose_layers` | `{ image, num_layers: 2–8 (default 4), description: 'auto' \| text, go_fast, seed?, output_format: 'png' }` → `output: string[]` (one URL per layer). Also `output_quality`, and `disable_safety_checker`, which isn't used. |
| `bria/remove-background` (official) | `remove_background` when routed to Replicate | `{ image, preserve_alpha: true }` → `output: string`. 1.3 s, and clean: a chest cut off a stone floor, $0.018. |
| `chenxwh/depth-anything-v2` (community, pinned version) | `normal_map { method: 'depth' }` | `{ image, model_size: 'Large' }` → `output: { color_depth, grey_depth }`, light = near. Only `grey_depth` is downloaded. The first run after an idle spell waits about 30 s to boot, which isn't billed. |

**What a layer split really does, seen live (1 Nov 2026).** A 1536×1024 painted tavern, six runs, $0.67 with the mockup and the matte:

- **The description decides the split.** The asset's description ("cosy fantasy tavern interior mockup") left the barrel with the chest and the stool with the table, and gave near-identical layers and layers of nothing but ghosts. Listing the things in the room ("a wooden table, a round wooden stool, a brass lantern, a tankard, a tall barrel, an iron-bound chest, stone floor and timber walls") put each of them on its own layer, with the floor shadow on another, and made the background a clean plate: the objects were painted out, not left as silhouettes. This is the one setting worth attention, and the tool description says so.
- **The seed matters, and repeats exactly.** The same seed, description and layer count gave the same split, to the pixel. Of the three named runs that differed, one separated everything and two left some objects joined. So run two or three seeds (about $0.11 each) and look at the sheets.
- **`go_fast` changes nothing that matters.** Off, the run costs $0.04 more, takes 5 s longer, and returns the same size. The default stays on.
- **Layers are 768×512 for a 3:2 image,** about 640² whatever the settings. They're scaled back to the source and take its fine detail where they still show what it shows (`image/detail.ts`, below).
- **Layers come in no fixed order.** The background was second in the two unnamed runs and first in the named ones, and one run also had a solid grey layer. `layers.json` records coverage, but nothing can rely on position.
- **The model completes what's hidden.** The stool layer has all its legs, and the table layer has the part behind the stool. That's the point of it over a matte, and why the layers aren't cut-outs of the source.
- **Objects can be drawn twice** (a dark stool and a lit one), and faint layers are common: most layers have 50–70% of their pixels at alpha 1–63, ghosts of other layers' outlines, glows and shadows.
- **The safety filter drops layers.** All four runs with a named description lost one or two, and the two without lost none, logged as `Error running safety checker: Unable to infer channel dimension format` then `NSFW content detected in image N`: the checker failing, not a judgement on a tavern. No object went missing in any run, but what the dropped layers held is unknown, because `disable_safety_checker` wasn't tried. Atelier warns when fewer layers come back than were asked for.

**Detail** (`image/detail.ts`): a layer that came back smaller is soft once scaled up. The source minus a copy of it taken through the same round trip is exactly the detail that was lost, so that's added back, in full where the layer is within 16 of that blurred copy, fading to nothing at 40. Past that the model painted something the source hasn't got, and the layer is left alone. On the tavern that's 64% of solid pixels, and planks, rivets and the chest's lock come back. `sources/` keeps what the model returned.

---

### 9.5 fal.ai — built; TRELLIS.2 and Hunyuan3D run live

- **Seen live (QA round, 22 Nov 2026):** TRELLIS.2 made a chibi's big head a disc about a third as deep as wide, with a texture baked far darker than the still (§6.8 `colour`). Hunyuan3D v2 refused the transparent still with a 422 ("Failed to generate 3D mesh from this image… (IndexError)"); its input is now flattened onto white, every model takes `seed`, and a refusal says which generator to try. Multi-view: `hunyuan3d-mv` (`fal-ai/hunyuan3d/v2/multi-view`: `front_image_url`, `back_image_url`, `left_image_url`) and `trellis-multi` (`fal-ai/trellis/multi`: `image_urls`), from fal's docs, untested live. `generate_model { views: 'auto' }` sends the asset's own `stand/n` and `stand/w`. After any character's model, its depth over width is measured at the head (above the neck, the narrowest band in the upper half, where the head is widest) and the body (45–70% of its height); below 0.5 and 0.3 it warns. On the session's models: TRELLIS.2 0.48 (flagged), Ludo hero 0.76, Ludo prop with a back 0.24 (flagged).

- **Base URL:** `https://queue.fal.run`, with `Authorization: Key <FAL_KEY>`. Docs: `https://fal.ai/docs/model-apis/model-endpoints/queue`; each model's schema is on `https://fal.ai/models/<endpoint>/api`.
- **Queue:** `POST /<endpoint>` with the input as JSON → `{ request_id, status_url, response_url, cancel_url, queue_position }`. Status and results use only the owner and app (`fal-ai/hunyuan3d/v2` → `fal-ai/hunyuan3d/requests/<id>/status`; the full path is a 405), so the job id is the status URL's path, with the endpoint after `#` for pricing. `GET …/status` → `IN_QUEUE | IN_PROGRESS | COMPLETED`; a failure is `COMPLETED` with `error` and `error_type`. `GET …/requests/<id>` is the output. `PUT …/cancel`. Polled every 3 s through `pollJobs`; a POST is never resent (`fetchWithRetry`).
- **Images in:** data URLs. **Files out:** `{ url, content_type, file_name, file_size }` on fal's CDN, downloaded at import.
- **Cost:** none in the response. `FAL_MODELS` list prices, recorded when a job completes (a failed one costs nothing in the ledger), marked estimated: TRELLIS.2 $0.30, Hunyuan3D v2 textured $0.48 ($0.16 × 3), SAM 3D Objects $0.02 (the feasibility study's, 15 Nov 2026; the model pages list none).
- **Balance:** no endpoint for keys; `usage_balance` shows a note.
- **Phase 9 endpoint:** `fal-ai/meshy/rigging` `{ model_url, skeleton_template: 'mixamo', height_meters: 1.7 }` → `rigged_character_glb`, $0.20, priced at submit. Untested live.
- **Phase 8 endpoints** (also from fal's docs, 16 Nov 2026; untested live): `fal-ai/sam-3/3d-body` `{ image_url, mask_url, include_mhr_params, export_meshes }` → `metadata { keypoint_names (70, MHR), people[] { keypoints_2d, keypoints_3d, … } }`, about $0.02; `fal-ai/meshy/rigging/multi-animation` `{ model_url, animation_action_ids (0–696, up to 10), skeleton_template, height_meters }` → `rigged_character_glb`, `animations[]` (each clip's files; their shape isn't documented, so any GLB or FBX URL in a clip is taken), `rig_task_id`, $0.20 plus $0.12 a clip. fal re-rigs on every call, so clips are best asked for ten at a time. Both are priced at submit (`costRecorded`).

| Name | Endpoint | Input | Output |
| --- | --- | --- | --- |
| `trellis-2` (default) | `fal-ai/trellis-2` | `{ image_url }` (resolution 1024, texture 2048, decimation 500 000 by default) | `model_glb` |
| `hunyuan3d` | `fal-ai/hunyuan3d/v2` | `{ input_image_url, textured_mesh: true }` | `model_mesh` (GLB) |
| `sam3d` | `fal-ai/sam-3/3d-objects` | `{ image_url, mask_urls: [the sprite's alpha], export_textured_glb: true }`. Without a mask it segments by `prompt`, which defaults to "car" | `model_glb`, `gaussian_splat`, `metadata[]` (`rotation` quaternion, `translation`, `scale`, `camera_pose`), kept on `model.pose` |

---

## 10. MCP tools

Every tool carries MCP annotations (`src/mcp/annotations.ts`): `readOnlyHint` (writes nothing; checked by running them in `test/annotations.test.ts`), `destructiveHint` (may overwrite or remove raw frames, records or settings; false for new things and derived ones made again for free), `idempotentHint`, and `openWorldHint` (talks to a provider). What a call costs has no MCP hint, so it's `_meta['atelier/cost']` (`free`, `sometimes`, `paid`) and leads the description.

### Implemented

| Tool | Notes |
| --- | --- |
| `project_init` | Creates `art/`, safe to re-run. Args: `name`, `render`, `projection`. |
| `project_status` | Config, style summary, assets (each with its stage; counted by kind and stage past 25), pending count, keys, env file, spend and caps, open human requests, web app URL, direction presets, and `nextSteps` (the first ten). |
| `next_steps` | Phase 12. Free. `assetId?`, `limit?`. The next steps (`src/core/nextsteps.ts`) as lines, each with its recipe and arguments or its web app route. |
| `project_config_update` | Deep merge into `atelier.json` (budgets, web, export). |
| `style_guide_get` / `style_guide_update` | The update is a deep merge (`null` deletes a key; arrays are replaced) and is validated. |
| `style_guide_derive` | Local and free. `files` (default: the style guide's references), `maxColors` (32), `name`, `dryRun`. Writes the palette and applies it, adds the images to `references` (copying them to `art/style/refs/` from elsewhere; a different image of that name is refused), and sets `render` and `resolution` from the verdict, only while no asset has raw frames and only when the images agree. A smooth verdict changes `render` only from `pixel`, to `painted` at `workingScale` 2 with `lanczos3`: `prerendered-3d` looks the same to a measurement. Returns the measurements, what wasn't applied and why, and each image (at most 1024 px) for Claude to read; wording is never touched. |
| `asset_create` / `asset_get` / `asset_list` / `asset_update` / `asset_history` | `asset_create` takes `references` (standing, checked to resolve) and `mirror: flip \| generate \| map` (default `defaults.mirror`) and notes when a painted canvas is small. `asset_get` includes raw and normalised frame counts, pending ops, candidate sets and export state. `asset_update` is recorded in provenance when it changes something. |
| `asset_revert` | Free. Without `genId`, the generations that can be restored, newest first; with one, puts it back. Each generation's PNGs in `sources/` go through the importer's own placing code (`placeImages`, `placeSheet`, `placeCharacter`, `restoreTiles`), so they're fitted to the asset as it is now, and `sources/` is only read. The job row says where they go. A sheet's grid comes from its `job-<id>.json`, a tile's corners from the record. Animations with normalised frames are normalised again. `index` picks from a candidate set. Reverting a PixelLab character sets `provider.pixellab.characterId` back. Warns when it replaces `import_frames`, `clean_strays` or `animate_retime` work, which `sources/` doesn't hold, and when rest poses sat on those frames. Layers, depth, joints and 3D models aren't frames, so they aren't listed. Tried on real Ludo and PixelLab sources in copies of the test projects. |
| `asset_set_mirror` | Switch an asset between flipping and drawing every direction. Real views kept in `unmirrored/` are restored for free; other directions that stop being flipped are removed and listed to generate. |
| `generate_character` | PixelLab: a persistent character in the asset's directions (optional `proportions`); with `references`, built from that image (`/create-character-v3`, or `/create-character-pro` in pro mode), so imported concept art becomes an animatable character. Other providers: `generate_image` of the primary direction, then `generate_rotation`. Writes to `raw/<animation='stand'>`. Takes `references` / `styleReferences` (§6.2), and `styleFrom` (Phase 21: another asset's PixelLab character as the style character). |
| `generate_image` | One still into `raw/<anim>/<dir>`, with the facing added to the prompt. Takes `references` / `styleReferences` (§6.2), as does `generate_variations`, and `styleFrom` (Phase 21: on PixelLab, `/generate-with-style-v2` candidates at the canvas's size; elsewhere the asset's stills as style references). |
| `generate_variations` | 2–8 candidates into `candidates/<genId>/`, plus a captioned sheet. |
| `candidate_select` | Promote candidate #n into raw (defaults to where the set was aimed). |
| `generate_rotation` | One still → the other non-mirrored directions. `method: 'redraw'` (default): PixelLab 8-rotations from the exact still, Ludo camera rotation from the larger original behind it. `method: 'proxy'`: Ludo Directional Sprites, §9.2: a 3D model of the front view (kept in `sources/`), rendered in each direction into `raw/<animation>/<dir>`, on the mirror map. `proxy`: `model`, `style`, `styleParams`, `perspective`, `image`, `backImage`, `redraw`, `rebuild`, `preview` (free, writes nothing); defaults in `providerStyle.ludo.proxy`. `method: 'model'` takes `model.engine` (Phase 14: `builtin` or `blender`), `model.perImage` (redraws: directions to a call) and `model.pixel` (`local` or `pixellab`). Each paid step is its own op, so a timeout leaves a step for `job_wait`, and calling again carries on without paying twice; a chain the budget can't finish doesn't start. Naming the source in `directions` renders it too. |
| `edit_image` | Edit one raw frame, optionally with a mask. `n > 1` → candidates. `paintover` (Phase 6): an RGBA PNG the frame's size, laid over the frame; its painted area grown by `grow` px (default about 3% of the frame's longer side, at least 2) becomes the mask, joined with `mask` if one is given, and the prompt asks for that area to be redrawn cleanly in the sprite's style, keeping the paint's shapes and colours. OpenAI and Ludo. |
| `remove_background` | Per raw frame. |
| `animate_from_prompt` | PixelLab (character id; v3 action or template) or Ludo (each direction's still → sprite sheet). Generates only non-mirrored directions. |
| `animate_transfer_motion` | Ludo: a named motion, or a video's, on each direction's still, one job per direction. `preset`, `video` or `motion` (the character's rigged model playing it if it has one, else a mannequin; a big-headed character with no rest poses refused unless `confirmTypicalBody`), `directions`, `frames`, `duration` (default the preset's, or the guide video's length), `fromAnimation`, `fps`, `mode`, `prompt`, `model`, `perspective`, `acceptSeam`, `fitDuration`, `qa` (`minHeadRatio`, `maxSeam`, `retries`), `sheet`. A preset's existence, a 3D loop's seam, and the length against the model's valid durations (Phase 11: `Provider.transferDurations`, Ludo's `LUDO_DURATIONS`) are checked before anything is paid for. |
| `motion_presets` | Free. Ludo's named motions, by `search` words. |
| `animate_edit` | Phase 21. Ludo's sheets of an animation changed (accepted for 7 days): `mode` `prompt`, `outpaint`, `fix_loop`, `improve`, `adjust` (free) or `rotate` (another view, from its still); `directions`, `prompt`, `references`, `model`, `duration`, `frames`, `loop`, `frameSize`, `from`, `fromAnimation`, `fps`, `sheet`. |
| `upscale_image` | Phase 21. Ludo, 0.5 credits: a still at up to 4×, kept in `sources/` as the larger picture behind it (`largestSource`). `image` (a frame reference). |
| `animate_from_keyframes` | Ludo: up to three keyframes (`raw:stand/s`, `frames:walk/w/3`, or a path). Phase 18: `provider: 'pixellab'`, `/interpolation-v2` a pair of keyframes (14 in-betweens up to 64 px, 2 above), the keyframes put back around them. |
| `generate_pose` | Phase 18. Paid (Ludo `/assets/sprite/pose`, 0.5 credits a result). Each direction's still in a named pose as a one-frame animation; Ludo's `motion_prompt` kept as its `action`; `variations` become candidates. |
| `animate_retime` | fps, mode, or resample to n frames. Local. |
| `job_status` / `job_wait` / `job_cancel` | Provider jobs (`gen_…`) and human requests (`hum_…`). `job_wait` with `assetId` collects everything pending for the asset. |
| `asset_collect` | Kept from Phase 0; same as `job_wait { assetId }`. |
| `usage_balance` | Every configured provider, or one: a bar per meter (remaining / total / renewal) plus the normalised JSON. Same data as `atelier balance [--json]` and the dashboard. |
| `usage_report` | Session and all-time spend, caps, and the latest ledger rows. |
| `import_frames` | PNG files, or a sheet sliced by `columns`/`rows` or `cellWidth`/`cellHeight` (empty cells skipped). |
| `normalise_frames` | raw → frames, with a drift report, palette enforcement and a contact sheet. |
| `contact_sheet` | `raw` or `frames` stage. |
| `quantise_palette` / `palette_extract` | See §7. |
| `pixelate` | Local. Painted frames to pixel art (`pixelSize`, `colours`, `remove`), stored on the asset, rebuilt by every normalise. See §7. |
| `qa_walk_cycle` / `qa_report` | See §7. |
| `qa_review` | Phase 15. Free. Without `findings`: the contact sheets (up to three animations, or `animation`), the style and asset references, and a rubric from the style guide (light, camera, palette, negatives, directions) and a kit's slot rules, for the client's vision to judge. With `findings` (`severity`, `mark`: a box or pin with its note), `summary`, `by`: kept as `asset.review`, drawn on their frames; the Overview tab lists them with Fix this (an edit task scoped to the mark's frame). |
| `clean_strays` | Remove detached specks from raw frames (`maxShare`, `dryRun`), then re-normalise. |
| `preview_gif` | `exports/<id>/<id>_<anim>_<dir>.gif`, returned as `image/gif`. |
| `export_asset` / `export_project` | Sheet, content fragment and preview; the project export also writes the combined `exports/content.json`. A kit (Phase 13) exports its bodies first (their items in its content list), its parts as its sheet, a mask sheet per tint key (`<id>-tint-<key>.png`, `<id>-tint-<key>-atlas`, the sprite's `tint-<key>` layer; bodies too, for their `bodyTints`), the `<kit>-kit` item and `kit-runtime.js`. |
| `human_pick` / `human_review` / `human_mask` | Create a request and return its URL immediately (they never wait: the user can't see the URL while a tool call runs). `human_mask` asks for a mask over one raw frame; `job_wait` returns its path for `edit_image`. Where widgets render (Phase 10; `human_mask` Phase 20), answered in the conversation instead, the answer arriving as a message. |
| `decompose_layers` | An image (path or frame reference) → 2–8 RGBA layers in `layers/<genId>/`, plus a sheet with each layer's coverage. `description` decides the split: name the objects (§9.4). A new `assetId` with an image path becomes a `scene` asset first. Replicate only. |
| `outline` / `drop_shadow` | Local. `drop_shadow { shape: 'model' }` (Phase 14): the shadow frames rendered beside a model's directions (`shadow/`), scaled to the canvas; directions with none get none, with a warning. Bake into every frame (default) or `as: 'variant'`. Stored on the asset, re-applied by every normalise; re-normalises at once when the asset has frames. `remove: true` takes it off. |
| `hit_flash` / `silhouette` | Local. Variant animations by default (`<anim>-hit`, `<anim>-silhouette`), `animations` to limit them; or `as: 'bake'`. Phase 19: `frames` (a list, or one per animation) keeps only those frames (`derived.frames`), and the export adds `<id>-variant-frames`. |
| `palette_swap` | Local. `as: 'asset'` (default): a new asset `newId` (default `<id>-alt`) with the source's raw frames and the swap baked in, normalised; again to refresh. Or `bake` / `variant`. |
| `generate_tileset` | PixelLab. A Wang corner set of two terrains (`lower`, `upper`, optional `transition`; 16 tiles, 25 for cliffs), or a sidescroller platform set (default when the projection is side), into a `tileset` asset created from `tileSize` if missing. `terrains` names them; `lowerReference` / `upperReference` / `transitionReference` are images of each terrain. Phase 17: `chainFrom` (another tileset), `chainTerrain` (default its upper), `chainAs` (`lower` default). |
| `generate_tiles_pro` | Phase 17. PixelLab `/create-tiles-pro`, a background job; tiles from `GET /tiles-pro/{id}`'s `storage_urls`, connectable ones with their `tile_rules` mask. `shape`, `feature` (`roads`, `tileset`, `building`), `tileSize`/`tileHeight`, `name`, `view`, `outline`, `styleImages`, `building`, `elevation`, `boundaryAmplitude`, `seed`. |
| `tile_from_model` | Phase 17. Free. Another asset's model rendered into a tileset's tiles at its camera, one per turn, one scale and ground point. |
| `import_tileset` | Local. Slice a tile sheet (`tileSize`, `tileHeight`, `spacing`, `margin`) into a tileset asset, skipping empty cells; names `t-<row>-<col>` or `names`. Together with `import_frames { sheet }` this covers the planned standalone `slice_grid`. |
| `collision_shape` | Local. `box`, `feet`, `circle` or `polygon` from the pre-effect frames, or `set`; returns the shape in canvas px and from the pivot, and a frame with it drawn on. Phase 19: `animation` (its own, in `asset.collisions`), `perDirection`, `frames`, `direction` with `set`. |
| `extract_objects` | Local. Objects in layers (default: every layer of the latest set) or any image with transparency: 8-connected components above `threshold` (16); objects at most `mergeDistance` empty px apart (default 1.5% of the longer side) merge, but a piece smaller than `minArea` only joins the first object near it, so trails of specks can't chain objects together; objects whose box covers more than `maxShare` (0.6) of the image are skipped as background, and objects under `minSolid` (0.25) solid pixels (alpha ≥ 200) as faint: live, every real object was 0.75–0.97 and every glow, shadow and ghost 0.12 or less. Objects on two layers that share 60% of their pixels are one object, and the copy closest to the source is kept (the lit stool: 6.6 from the source, against 17.3 for the dark one). `into: assets` makes one prop asset per object (`names`, or `<prefix>-01…`; `scale`, `padding`); `into: candidates` fits them to `targetAssetId` for picking; `into: references` makes each a reference asset (prefix `<assetId>-ref`). `dryRun` lists and shows them without writing. Phase 17: each prop cut into assets keeps its `placement`; `matte: true` (paid) mattes an opaque mockup first, kept as a one-layer set (`matte: true` in its `layers.json`) and reused. |
| `scene_layout` | Phase 17. Free. Writes `exports/<scene>/<scene>-layout.json` from the props' placements. |
| `scene_blockout` | Phase 17. Paid (fal SAM 3D Objects). The scene's props in 3D, one mask each: the scene's model is the combined GLB, each prop's its own `individual_glbs` object with its `metadata` pose. |
| `skeleton_create` | Local. A skeleton in `art/skeletons/<id>.json` (default `humanoid`) with motion templates; again to add missing templates, keeping motions already there. Phase 18: `body: 'quadruped'` (17 joints, `quad-walk-8`, `quad-trot-6`, `quad-idle`), sent to PixelLab as a custom `rig`. |
| `skeleton_estimate` | The joints of a character in each direction's still, as rest poses on `asset.rig`, with the stills and skeletons on a sheet. `method`: `pixellab` (0.1 generations a direction) or `fit` (free, rough; the default without a key). |
| `skeleton_animate` | Local. Add or change a motion: `template`, `keys` (`{ at, pose?, bones? }`; a loop closes itself), or `tracks`, plus `poses`, `frames`, `duration`, `mode`, `contacts`, `groundLock`. |
| `skeleton_render_guides` | Local. A motion drawn frame by frame, on the character's still or a stand-in figure. With an asset, also saved to `guides/`. `over: raw` lays the requested skeletons on the frames that came back. |
| `animate_from_skeleton` | PixelLab. Draws a skeleton's motion on a character, into `raw/<as ?? animation>/`, one op per direction, 3–15 frames; contacts come from the motion. `templateId` picks the body joint depth comes from. |
| `human_pose` | The skeleton editor: drag a character's joints on each direction's still and try a motion on them. Returns straight away; `job_wait` returns what was saved, the animations to redraw, and a rest sheet. `motion` picks the motion offered first. Phase 20: a widget where the client renders them. |
| `generate_model` | Phase 7. Paid. An asset's still (`from`, default `s`; or `image`), as the larger original behind it, → a GLB in `models/<genId>.glb` and `asset.model`, through `runOp` (kind `model`): fal (`trellis-2` default, `hunyuan3d`, `sam3d` with the sprite's alpha as its mask) or Ludo (`prop`, `hero`; `backImage` for `prop`). Warns when the image's background isn't transparent or `from` isn't a front view. Returns the model from the 8 compass directions at the game's camera. Phase 14: `rig` (Ludo: rigged as it's made, a credit more; the rig is the same GLB), `sheet` (`ref:<id>` of a model sheet: its front is the input, its side and back go to multi-view generators and Ludo's prop; `acceptSheet` overrides failed checks), fal `tripo`, and `candidates` (`'default'` or `[{ provider, model, seed?, views?, sheet?, rig? }]`): a tournament, each entrant its own op under one `tournament` id, scored by `model_score` once all are in and the best kept. |
| `direction_audit` | Phase 14. Free. With a model: each drawn still's yaw and pitch, fitted over the whole turn (`measureStill`), saved as `drawnAt` (source `model`), with a sheet of each still beside the model at that angle; notes say when most stills disagree the same way (the front is off) and which stills were drawn as another direction. Without one: the stills and a rubric, for the client's vision to `record` (source `vision`). `rename { from, to }` swaps two directions' raw stills (and their `drawnAt`); `keepAsReference` keeps a still as a reference labelled `<dir>-pitch-<n>`. |
| `model_score` | Phase 14. Free. Scores the model (or `tournament`'s models, or `all` with the history) against every drawn still: the front found on the still drawn nearest it, each still fitted within ±20° and ±10° of where it was drawn (its `drawnAt`, else its name and the camera). `pick` keeps the best as `asset.model` and fits it. Returns the standings and the report card. |
| `model_fit_view` | Phase 7. Free. Renders the model over a grid of yaw (every 15°, or ±30° round a front set by hand or with `keepFront`) and pitch (0–80°, or the given `pitch`), each registered to the still's box, scored by silhouette IoU less 0.3 × a colour distance (4 × 4 cells, mean-relative) that tells front from back; refines at 5°, 2.5° and 1°, then scale and offset at full size. Writes `model.fit`, and `model.front` (whole quarter-turns within 20° become the front; the rest is `fit.yaw`) unless set by hand. With the front kept, a best IoU under 0.5 searches the whole turn too and keeps the better, saying so (Phase 11). A good fit (IoU ≥ 0.7) 15° or more from the asset's camera is reported with the camera to set (`cameraNote`). Returns the sheet with the overlay. |
| `render_model` | Phase 7. Free. Any direction or yaw, pitch, mode, fov and passes, framed on the asset's working canvas at its scale (or a square `size`). Writes nothing. |
| `generate_rotation { method: 'model' }` | Phase 7. Renders the model at the asset's camera (`style.views`, by kind; Phase 11) into `raw/<animation>/<dir>`, one frame each, for the asset's directions or `directionPreset` (which replaces them, with a default mirror map if the asset flips), with one scale (the fit's, else one that fits every direction; kept on `animations.<a>.rendered`) and the ground point on the pivot. `model.output`: `direct` and `pixel` (adds a `pixelate` recipe when there's none) are free and normalised at once; `redraw` sends each render (scaled up, nearest) and the source still to the edit route, then `importRedraw` lays the redraw's figure onto the render's box and warns below 90% IoU. Warns when a render reaches the canvas edge. |
| `human_model` | Phase 7. Opens the Model page as a `model` request; its edits apply as they're made, and `job_wait` returns the model as saved and its sheet. |
| `motion_list` / `motion_get` | Phase 8. Free. The game's and the library's motions (`where`, `tag`, `search`) with length, loop, tags, source and licence. `motion_get` adds contacts, the loop seam, travel and bones, and a sheet of the mannequin from four directions at the game's camera (with `assetId`, that character's body). |
| `motion_import` | Phase 8. One of `file` (free: BVH, FBX, GLB/glTF, VRMA, SMPL .npz/.json), `meshy` (up to 10 library ids, paid through fal, saved as `meshy-<id>`) or `fromSkeleton` (a skeleton's side-view motion made 3D, free). `into` library (default) or project; `id`, `name`, `clip`, `fps`, `boneMap`, `inPlace`, `face`, `tags`, `license`, `redistributable`, `up` (SMPL), `overwrite`. Mixamo-named rigs are marked not redistributable. Returns the motion and its sheet. |
| `motion_edit` | Phase 8. Free. In place (the game's copy first), applied in this order: `trim`, `cycle` (`true` or `{ start, period }`: one whole cycle, its seam spread), `loop` (frames to cross-fade; reports the seam in typical steps, and warns when the clip isn't about one cycle), `mirror`, `turn` (degrees or `front`), `neutralise` (`{ bone: keep }`), `speed`, `duration` (seconds), `frames` (exactly, keeping the length), `fps`, `inPlace`, `newId`, `saveAs`, `name`, `notes`, `tags`, `addTags`, `removeTags`; `sheet: false`. `history` (`undo`, `redo`, `revert`; on its own) steps through the kept edits (§6.8). |
| `motion_delete` | Free. Removes a motion and its history, the game's copy first unless `where`; can't be undone; names the game's animations drawn from it. |
| `motion_blend` | Phase 18. Free. A transition motion (source `blend`, tag `transition`): `frames` of smooth fade, into a loop's closest phase; `include: 'all'` for both motions with it; says which frame of the second to go on from. |
| `motion_export` | Phase 18. Free. VRM Animation (`exports/motions/<id>.vrma`), `rootMotion` puts travel back. |
| `motion_catalogue` | Phase 18. Free. Searches the snapshot of Meshy's 677 humanoid clips. |
| `motion_from_video` | Phase 18. Paid (fal SAM 3D Body, about $0.02 a frame). ffmpeg's frames, one job each (direction `frame-<i>`), built into a motion (source `video`) when all are back. |
| `body_estimate` | Phase 8. `method: rest` (free) measures `rig.body` from the rest poses; `sam3d` runs SAM 3D Body (about $0.02). Returns the measurements and a mannequin with the body. |
| `rig_model` | Phase 9. Paid. `type` humanoid (default for characters), quadruped or other; `provider` ludo (default; `/assets/3d-model/rig`, `rig_type` humanoid_template or general, `joint_naming` mixamo; 1 credit) or fal (Meshy, humanoids; $0.20). The rigged GLB goes to `models/rig-<genId>.glb` and `model.rig`, its joints mapped to VRM bones by the importers' bone maps; warns when a humanoid's bones aren't all found or there's no skin. Returns the rig from four directions. |
| `model_texture_edit` | QA round. Free. Recolours base-colour texels in an HSV range (`select`) to `to` or the median of `sample`, shaded by each texel's value against the selection's median and feathered (`grow`). Phase 14 (the Model page's Texture tab, `POST /api/assets/:id/model/texture`): `paint` (texture coordinates painted on a render, grown by `radius` texels) instead of or with `select`, and `sampleAt` (a colour picked on the model) or `fromStill` (the fitted still's colours through the fit) instead of `to`; both the model's and the rig's GLB (which carries its own copy) are rewritten into new files, their image buffer view swapped and the binary chunk repacked; the old record goes to `modelHistory`. `dryRun`. |
| `model_share` | QA round. Free. Copies a model, rig and clips into another asset's `models/` (a different file of the same name is kept as `<from>-<name>`), with the record, front and fit; the target's old model goes to `modelHistory`. |
| `model_hold` | Phase 19. Free. Another asset's model on a bone of the rigged model (`model.held`), placed at rest by `grip`, `offset`, `rotation`, `length`; `animate_from_model` direct and pixel render each as a layer `<animation>-<name>` (`layer` on the spec). |
| `model_clip_pick` | Phase 18. Free. Keeps one of a prompted clip's candidates under the call's name, the others off the list (files kept); without `keep`, the candidates side by side. |
| `model_clip` | Phase 9. Paid (Ludo). `preset` (`/assets/3d-model/animate-preset`, `mirror`, `inPlace`) or `prompt` (`/assets/3d-model/animate`, `variants` candidates, `loop`): animation-only GLBs into `models/clips/`, listed on `model.rig.clips` (prompted candidates as `<name>-1` …), their mp4 previews in `sources/`. Clips play by joint name. |
| `animate_from_model` | Phase 9. A library `motion` (humanoid rigs) or a `clip` on the rigged model. `direct` and `pixel` (free): every direction (a list or a preset) × frames (default the length at `fps` 10, 2–64) rendered at one scale (the model's, carried over by the rig's height) with the ground point on the pivot; contacts, mode and fps from the motion; `rendered.motion`/`clip` recorded; normalised by the tool. `frames: 1` renders a still: posed `at` (0–1), or with no motion or clip the rig's rest pose. `video` (Ludo): the character's own model playing it, rendered lit on white at each direction's view, as `animate_transfer_motion`'s video (`framesFor`), with `prompt`, `fromAnimation`, `duration` (default the performance's length), `fitDuration`, `model`, `frames` and `qa` passed through; contacts set from the motion on the frames Ludo returned (cleared when it has none); and a hands check when it comes back. Paid outputs refuse a jumpy loop unless `acceptSeam`. The rig is turned by `rig.front`. `keypoints` (PixelLab): measures `rig.body` from the rig (`bodyFromRig`, unless SAM 3D measured it) and calls `animate_from_skeleton { motion }`. `ludo` (Phase 21): Ludo renders the rig playing a `preset` or `clip` in a Directional Sprites `style` (`styleParams`, `perspective`, `mirror`), 1 credit a direction. `render_model` takes `motion`/`clip`/`at` for a posed still; `POST /api/assets/:id/model/pose` gives the Model page frames. |
| `motion` on `animate_from_skeleton`, `skeleton_render_guides`, `animate_transfer_motion`; 3D ids in `export_cutout { animations }` | Phase 8. A 3D motion where a skeleton animation's name goes: resolved through `resolveMotion` (rig.ts), which also feeds skeleton QA, the guides over raw frames and the joints page's preview. `animate_from_skeleton` records `animations.<a>.motion`, takes the frame count from the motion's length at 10 fps (3–15), its contacts from the motion's, and sends PixelLab the nearest of its 8 directions for 16 or 32. Cut-outs of a 3D motion add a `<bone>.depth` track that `CutoutSprite` sorts parts by. `animate_transfer_motion { motion }` renders a mannequin with the character's body at each direction's view and sends it as that direction's `video` (a data URL: MP4 with ffmpeg, else GIF, `videoFormat`), kept in `sources/` as `video-<dir>.<ext>`. |
| `attachment_keyframes` | Free. A point moving frame by frame in one animation: `keyframes` (canvas px, frames 1-based, one direction) or `joint` (a PixelLab label such as `RIGHT ARM`, followed per frame in an animation drawn from a skeleton or a 3D motion: the motion's joints on the rest pose, plus the frame's `pad`, taken to the canvas by the raw and pre-effect frames' boxes as cut-outs do), plus `offset`; `remove`. A point the asset hasn't got is added at the first keyframe. Returns the frames with the point marked. |
| `extract_objects { only }` | Phase 10. Keeps only the objects numbered (as a dry run lists them); the rest are skipped as "not chosen". The object picker widget calls it. |
| `human_annotate` | Phase 6. Claude asks you to point at something (`question`, and the stage, animation, direction and frame to open on). The page is the asset viewer with Pin, Box and Arrow. `job_wait` returns the marks and each marked frame drawn with them. Phase 20: a widget where the client renders them (the marks come back as a message; `job_wait` still draws them). |
| `annotate_frames` | Phase 6. Free. Claude draws numbered pins, boxes and arrows on frames (`annotations`, numbered if they aren't), or `fromQa: true` adds `qa_report`'s findings: a box round each stray speck it found, and round the sprite on a part with another warning or error. Returns the pictures and a `look` request whose page shows the marks over the frames with `message`; the user closes it, with a note if they like. Phase 20: the `look` widget shows the same marks; a reply comes back as a message, a plain "Got it" only as context. |
| `export_cutout` | Local. Cuts a character into parts on its bones and bakes the skeleton's motions (`animations`, `directions`, `overlap`, `samples`, `remove`), stored on the asset so `export_asset` repeats it. Returns a sheet of the parts, the rest pose and the first motion. Phase 19: `points`, `held`, `normals`. |
| `normal_map` | Normal maps per frame (`method`, `strength`, `bevel`, `detail`, `relief`, `flipY`, `animations`, `remove`), stored on the asset, rebuilt by every normalise, exported as `<id>-normals.png`. `method: 'bevel'` is local and free; `'depth'` pays Replicate once per drawn frame and keeps the result (§7); `'model'` (Phase 7, free) renders the model's normal pass for directions rendered from it, at their scale, brought to the canvas and cut to each frame's alpha (a flip takes its source's, red mirrored), and uses the bevel elsewhere. Returns a sheet of the frame under three lights. |
| `reference_create` | Free. A reference asset from images (paths or `ref:` specs) or, in the web app, uploads: `id`, `description` (the subject of later drawings), `labels`, `split` (each image cut into its figures: transparency, or a flat background keyed out by a flood fill from the edges; figures in rows, left to right), `append`. Returns a sheet of the images captioned with their labels. |
| `reference_extract` | Cut things out of an image into a reference: `regions` (boxes with labels), `mask` (white = keep, limits the boxes or is one piece itself), or `taskId` (its box marks, which must be on raw frames, and its mask; `marks` picks boxes). `image`: a frame reference, `layers:<genId>/<n>` or a path (default the asset's first image). Labels are slugs of the box labels or notes. `cleanup`: `none` (free), `background` (background removal, one op per crop) or `redraw` (an image per crop, drawn whole on transparency from the crop as subject reference: PixelLab or OpenAI). Each paid crop is its own op replacing its own image, so a refused one leaves the crop. |
| `reference_generate` | Paid (PixelLab or OpenAI). From `from` (`ref:` specs, bare asset ids, paths; up to 4 images sent as subject references) into reference `id`: `mode` `variations` (`items` or `count`), `turnaround` (`directions`, default s w n; labels are the directions), `poses` (`items`), `custom` (`items`) or `model-sheet` (Phase 14: front, side and back, level, orthographic and flat-lit, a character in an A-pose; a sheet by default; checked after drawing for one height and a plausible side). `layout: separate` (default) is one request per item in one op (`submitEach`); `sheet` is one request whose image is split into figures, labelled when the count matches, else numbered or kept whole with a warning. The subject is `description`, else the source's. Sizes: about 1024 px on the longer side (pixel art: the source's size, 64–256), × columns for a sheet. A refused budget or failed first request leaves no empty reference. |
| `reference_list` | Free. Every reference and scene, with its `ref:` names, how it was made and what from, and the assets whose standing references point at it. |
| `web_app` | The web app URL. |
| `task_list` | Free. Claimable tasks by default (queued, or claimed by a stopped session), or `status` (one status, `open`, `all`), `assetId`, `limit`. In the queue's order: id, kind, asset, title, mode, cap, estimate (with its basis), dependencies, `ready`, and with `budgetUsd` whether each fits; a batch total of the ready ones. `budgetUsd` starts a run in this session capped at that spend (§2). |
| `task_get` | The whole task as JSON (the brief, thread, result, claim, baseline, estimate), then images, each labelled: the scope's frames now; each annotated frame with its marks numbered (frames enlarged to about 512 px); the mask tinted over its frame (`maskAt`, else the scope's first frame); the paint-over alone and over its frame; the references. Missing files are listed, not fatal. |
| `task_claim` | Refused while another live session holds it, while a dependency is unfinished, or when its estimate won't fit what's left of the run's budget. Records `baseline`, snapshots the scope and starts tagging. Says what the task's mode asks for next. |
| `task_update` | `message` (thread), `block` (a question: blocked, claim let go), `plan` (plan mode: blocked for a go-ahead), `release` (back to the queue). |
| `task_complete` | `summary` (and extra `generations` / `requests`): status `review`, `result` with the tagged generations, requests and spend, the claim let go. Returns a before/after sheet. |
| `task_create` | A task from Claude: `draft` unless `queue: true` (only when the user asked). `template` (Phase 16) fills in what's left out: kind, title, scope, policy, a brief's animations, and its instructions before the given ones. |
| `direction_note` | Phase 16. Free. Lists the notes that apply (the style guide's, an asset's with `assetId`); `add { text, prompt?, kinds? }`, `edit { id, text?, prompt? }`, `remove`. |
| `template_list` / `template_save` | Phase 16. Free. The task templates in `art/templates/`; save one (replaced whole) or `remove` it. |
| prompt `complete-queued-tasks` | `budgetUsd?`, `assetId?`, `limit?`, `tasks?` (ids). The processing protocol (§12, Phase 5). The server's `instructions` summarise the queue too, so "complete any queued tasks" works without the prompt. |
| prompts `new-prop`, `new-character`, `add-animation`, `fix-loop`, `vehicle-directions`, `audit-asset`, `what-next` | Phase 12. Each recipe's inputs as string arguments (coerced by its zod schema); the text is its `instructions`: the steps, naming the tools. |
| `kit_create` | Phase 13. Free. A kit (§6.3 `kit`); cuts its parts, then (unless `track: false`) tracks the head anchors and normalises the bodies, which locks their heads. Returns the parts sheet and some random villagers. |
| `kit_update` | Phase 13. Free. `patch` deep-merged (null deletes; `anchors` by hand are checked); parts that changed, or all with `recut`, are cut again; `track` (true or bodies) re-tracks and re-normalises. |
| `kit_part_add` | Phase 13. Paid: one masked edit per drawn direction. The bare head copied into the parts asset (`asset`, default the slot's other parts'), `edit_image` through the slot's masks, the part added and cut; edits still running are cut by `kit_update { recut }` after `job_wait`. Refused for joint slots and slots with no masks. |
| `kit_sweep` | Phase 13. Free. `count` (default 100) seeded villagers over every frame: scalp, region (outside the masks, or a redrawn painting), z, jump, missing. Each body frame × part pair once. Kept as `kit.sweep`; returns the issues and a sheet of scalp cases boxed. |
| `pose_still` | Phase 13. Free. The stand (unlocked) cut along the rig's bones (`cutParts` on the humanoid skeleton, joints from the rig projected and mapped through the figures' boxes) and moved into `motion`'s pose `at`; raw frames of `<motion>-pose` (or `animation`) per drawn direction, flips mirrored; `action: pose:<motion>@<at>`. |
| prompt `kit-add-part` | Phase 13. The recipe: `kit_part_add`, cut, a 30-villager sweep. Runs on the server from the web app. |
| resource `atelier://playbook` | Phase 12. `docs/playbook.md` (shipped in the package). The server's `instructions` point at it. |

**Conventions:**

- Tools return text (plus an image where useful) and set `isError: true` with a readable message instead of throwing.
- Generation tools wait up to `timeoutSec`, then leave pending jobs for `job_wait`, rather than returning job ids for Claude to poll.
- Human steps return straight away by default: Claude opens the URL in the built-in browser, then calls `job_wait`. Blocking inside the tool would stop Claude from opening the page.

### Widgets (Phase 10, built)

| Tool | View | Notes |
| --- | --- | --- |
| `contact_sheet`, `normalise_frames`, `preview_gif`, `qa_report` | `frames` | `_meta.ui.resourceUri` on each; `structuredContent: { view, assetId, stage, animation?, direction?, qa?: { status, issues }, version, pixel, webUrl }`. Their content blocks are unchanged. |
| `generate_variations`, `human_pick` | `picker` | `{ assetId, genId, target, pixel, requestId?, webUrl? }`. With no request, the widget picks through `candidate_select`. |
| `human_review` | `review` | `{ assetId, requestId, focus, stage, pixel, webUrl }` |
| `extract_objects { dryRun }` | `objects` | `{ assetId, args (the call's own, less dryRun and only), webUrl }`; the widget cuts with `extract_objects { only, names }` |
| `task_list` (no `status`) | `queue` | `{ rows: [{ id, title, kind, assetId, status, mode, ready, usd, estimate }], run, queueUrl }`; the text result adds `estimateUsd` per task |
| `usage_report` / `usage_balance` | `spend` / `balance` | `budgetStatus` / the balances, redacted |
| `export_asset` | `export` | `{ assetId, sheet, warnings, webUrl }` (not tilesets) |

App-only tools (`_meta.ui.visibility: ["app"]`; listed to every client, since visibility is a hint for hosts): `ui_frames { assetId, stage?, animation?, direction?, offset? }` (frames as data URLs, about 2.5 MB of PNG a call, `next` until null, with the asset's geometry and animations), `ui_candidates { assetId, genId? }`, `ui_state { requestId?, assetId?, genId?, taskIds? }` (`superseded` when a request was answered or cancelled, a set is gone or the asset is gone; the asset's `version`; the tasks' statuses), `ui_request_submit { id, result? | cancel }` (`submitRequest`, after marking the request watched, so Request changes goes to the conversation rather than the queue), `ui_tasks_select { ids, budgetUsd? }` (the chosen queued tasks first, in order; returns the run's words), `ui_objects { args }` (the dry run with each object's thumbnail), `ui_export_preview { assetId }` (`previewBundle`: the content list with images as data URLs, the packages' UMD code found as the HTML preview finds it, else unpkg URLs).

`human_pick` and `human_review` check `clientHasWidgets` (the client declared `io.modelcontextprotocol/ui` with the MCP Apps MIME type on initialize): then the text tells Claude to end its turn and wait for the answer as a message, with the URL as a fallback; otherwise it's the URL and `job_wait`, as before. A request linked to a task always takes the old path, since a queue run doesn't wait.

---

### Planned (Phases 19–21)

| Phase | Tool | Notes |
| --- | --- | --- |
| 19–21 | `hit_flash { frames }`, collision per direction and others | The backlog; each item names its tool |

## 11. Companion web app

- **Serving:** the MCP process serves it on `http://127.0.0.1:<port>`, using the same `Project` and SQLite database. The port is `web.port`, else a stable per-project port in 4870–4969; the next free one up to +20 is used if it's taken. `atelier web` serves it without the MCP server. Set `web.enabled: false` to turn it off.
- **Access** (`src/web/access.ts`, `web/session.js`): the API needs the project's token in the `X-Atelier-Token` header, reads included. Links carry it (`pageUrl`: `/?token=…#/route`); the page moves it to its localStorage and out of the address bar. Not a cookie, since cookies on 127.0.0.1 go to every port. One token per project in `$ATELIER_STATE_DIR/tokens/` (0600), kept across restarts so tabs and old links survive, and read by any of the user's processes that reuse a running web app. `/files/` URLs carry `k`, derived from the token (`fileKey`), since images can't send headers; it doesn't open the API. The client's own code is served to anyone and holds no secrets.
- **The game's files are untrusted.** `/files/` serves pictures, models and data only; anything else is a download (never a page or script on the app's origin), with a `sandbox` CSP for SVG. The Export page plays in `<iframe sandbox="allow-scripts">` from a self-contained document (`buildExportFrame`, sent by `GET /api/export-frame`), as it runs the game's own packages: they have no origin, so no token and no API. Every response refuses framing. Not covered: another program running as the same user, which can read the token.
- **Registry:** each running web app writes `<pid>-<port>.json` under `$ATELIER_STATE_DIR`, else `$XDG_STATE_HOME/atelier`, else `~/.local/state/atelier` (`instances/`), and removes it on exit; entries for dead pids are cleaned up when read. Before starting its own, an MCP server (or `atelier web`) reuses a live instance that answers for the same project root. `GET /api/instances` lists every running project with its open request count: the header has a project switcher, the page title names the project, and the Inbox points at requests waiting in other projects. (QA 28–29 Oct: a review for one game was waiting on port 4871 while the browser showed the other game's 4870.)
- **Security:** it only listens on 127.0.0.1. Requests whose `Host` isn't 127.0.0.1/localhost/[::1] are refused (DNS rebinding), as are cross-origin writes, writes that aren't JSON, and `/files/` paths outside `art/`. Asset PATCHes are validated against a strict schema (pivot, baseline, attachment points, status, defaults, animation fps/mode/contacts).
- **Human-step protocol:**
  1. A `human_*` tool makes sure the web app is up, writes a `pending` request row and returns its URL (`/#/request/<id>`) straight away. It never waits: during a tool call the user sees nothing new, so waiting first hid the URL (QA: a 900 s wait had to be interrupted).
  2. Claude gives the user the URL and opens it in the built-in browser, then calls `job_wait`.
  3. The person submits. The server applies the result (promotes the candidate; sets status, notes, pivot, baseline and attachment points, re-normalising if the geometry changed), records provenance, and marks the row `done`. A review answered with Request changes and notes after its `job_wait` stopped polling (`watched_until` has passed) also becomes a queued `edit` task; the result carries its id and the page says so.
  4. `job_wait { id }` returns the result and a contact sheet.
- **API:** `GET /api/status | instances | balance | jobs | ledger | history | style | requests[/:id] | assets[/:id] | assets/:id/qa` (a mask request also carries the frame's `image` URL and, once done, the `mask` URL; a pose request carries `stills` and the skeleton's `motions`), `POST /api/requests/:id/preview` (a pose request: `{ direction, joints, motion }` → `{ frames, fps }`, the real retargeting on unsaved joints, so the client has no copy of it), `POST /api/requests/:id` (a pose is `{ poses: { <dir>: { <joint>: { x, y } } }, note? }`: every joint required; a mask is `{ mask: <PNG data URL>, note? }`: painted pixels are those with alpha > 127 and not black; saved opaque, white = change; refused if empty or the wrong size), `POST /api/requests/:id/cancel`, `PATCH /api/assets/:id`, `PATCH /api/style` (`promptPrefix`, `negative`, `notes`, `palette.enforce`, `references`, which must exist under `art/style/`; provider settings stay with `style_guide_update`; returns the same view as `GET`: the guide, the palette's colours, references and other images in `art/style/` with URLs, and a sample prompt), `POST /api/assets/:id/normalise`, `GET /files/<path under art/>`. Tasks (Phase 5): `GET /api/tasks?status=a,b&assetId=` (rows with estimate, readiness, live claim, thumbnail), `POST /api/tasks` (create as `you`, `status` draft or queued), `GET /api/tasks/:id` (plus file URLs, the scope's frames before (snapshot) and now, linked requests, tagged history, dependencies), `PATCH /api/tasks/:id` (the brief, with `rev`; 409 when it changed), `POST /api/tasks/:id/queue | cancel | accept | reopen | answer | note | refs`, `POST /api/tasks/order { ids }`, `GET /api/tasks/estimate?ids=`. A refused move is a 400. `GET /api/status` adds `tasks: { waiting, queued }`. Phase 6: `POST /api/tasks/:id/markup` (annotations, `mask` / `paintover` PNG data URLs with `maskAt` / `paintoverAt`, `null` removes; with `rev`), `POST /api/tasks/:id/reject` (reverts to the baseline: the view plus `restored` and `warnings`), `GET /api/tasks/:id/preview` (what `task_get` shows, as data URLs), `GET /api/briefs` (canvases in use, direction presets, skeleton motions) and `POST /api/briefs` (the asset record and a `brief` task), `GET /api/assets/:id/rig` (each direction's start pose and still, the skeleton, the animations drawn from it; directions with no still are listed, not fatal), `POST /api/assets/:id/rig` (`{ poses, note }`, applied as `web_pose`, returns the frames to redraw), `POST /api/assets/:id/rig/preview` (as the pose request's, plus `draft`: an unsaved motion), `POST /api/references` (`{ id, description, images: [{ name, data }], split }`: a reference from uploads, free), `POST /api/assets/:id/extract` (`{ id, description, at, regions, mask }`: a free cut-out of boxes and/or a mask on raw frame `at` into a reference), `PATCH /api/assets/:id` also takes `references` (each must resolve) and `reference.labels` (one per image, unique); `GET /api/assets` adds `description`, `reference`, `references`, `labels`; `GET /api/assets/:id` adds `references` (each spec with its image URLs), `images` and `usedBy` for references and scenes; `GET /api/briefs` adds `references` (the library with image URLs) and `POST /api/briefs` takes `asset.references`. `GET /api/skeletons/:id`, `POST /api/skeletons/:id/motions/:name` (a whole motion, replacing the old one; bones checked; returns the assets and animations drawn from it). Phase 7: `GET /api/assets/:id/model` (the record, the GLB's URL, the view, working scale, light, each direction's yaw, the presets, each drawn direction's first raw frame, what was rendered), `POST /api/assets/:id/model` (`front`, `fit` or `primitives`, applied as `web_model`), `POST /api/assets/:id/model/fit` (`model_fit_view`), `POST /api/assets/:id/model/render` (`direct` or `pixel` only: a redraw is paid, so the page queues a task). `/render/*.js` serves the shared renderer, `/vendor/three/build/*` and `/vendor/three/examples/*` three.js. Phase 8: `GET /api/motions` (the motions, the library's folder, the characters with rest poses), `GET /api/motions/:id`, `POST /api/motions/import` (`{ name, data: a data URL, into?, id?, clip?, inPlace?, overwrite?, tags? }`), `POST /api/motions/:id/edit` (as `motion_edit`; this and `GET /api/motions/:id` return `history: { steps, undone }`, each an edit's notes, undone ones next-to-redo first), `POST /api/motions/:id/history` (`{ action: 'undo' | 'redo' | 'revert', where? }`), `DELETE /api/motions/:id` (`{ where? }` as JSON; returns `where` and notes), an import whose id is taken is a 409 with `exists: { id, where, free }` (`free` is the next unused id, `<id>-2`…), `POST /api/motions/:id/preview` (`{ assetId, direction, frames? }` → joints per frame on the character's body, its still and the fps; looking doesn't copy a library motion into the game). The joints page's and pose request's `motions` and `GET /api/briefs`'s list 3D motions too. Phase 10: `GET /api/assets/:id/export-preview` (`previewBundle`, 400 before an export or for a tileset); the widget preview's `GET /api/widget/tools`, `GET /api/widget/resource` and `POST /api/widget/call { name, arguments }`, which runs only the free tools with views and the `ui_*` tools through an in-process MCP client that declares MCP Apps (started on first use, closed with the server). Phase 12: `GET /api/status` adds `runs: { running, waiting, last }` (the last finished run, for notifications), `reviews` (tasks in review or blocked) and `config.budgets`; `PATCH /api/config` (`{ budgets: { perDayUsd?, perSessionUsd? } }`, `null` removes a cap; nothing else); `GET /api/assets` and `GET /api/assets/:id` add `stage`, `stageLabel`, `stages`, `nextStage`, `next` (the asset's next steps) and `qa` (the stored result, with `current`); `GET /api/next[?assetId=]`; `GET /api/recipes[?assetId=]` (the recipes for the asset's kind, or all: each with its inputs as JSON Schema, defaults, whether it would be a task, its estimate and whether it pays); `POST /api/recipes/:id` (`{ args, note? }` → `{ kind: 'run', run }` or `{ kind: 'task', task, estimate }`; refused with 400 for a paid recipe without `perDayUsd`, a wrong kind or bad inputs); `GET /api/runs[?assetId=&limit=]`, `GET /api/runs/:id` and `POST /api/runs/:id/stop` (every `/api/runs` call resumes waiting runs first, as does submitting or cancelling a request); `POST /api/assets/:id/qa-task` (`{ level?, where, message }` → a queued `edit` task scoped to the issue, with a box on the frame it names); `POST /api/assets/:id/export` and `POST /api/export` (every asset and the combined content list); `POST /api/assets/:id/effects` (`{ index | variant, off }`, re-normalised) and `POST /api/assets/:id/effects/preview` (`{ index | variant, at? }` → one effect alone on the frame before effects, as a data URL); `GET /api/history?limit=`. Phase 13: `GET /api/kits` (each kit, its bodies and part count), `GET /api/kits/:id` (the Studio's view: each body's frames, anchors and joints per animation and direction, flips included; each part's images, z and offset; slots, rules, tints, the kit's mirror, the last sweep, anchor gaps, the stage), `PATCH /api/kits/:id` (`{ patch, recut? }`), `POST /api/kits/:id/track` (`{ bodies? }`: track and re-lock), `POST /api/kits/:id/sweep` (`{ count?, seed? }`, default 30), `POST /api/kits/:id/fix` (a sweep issue → a queued `note` task). File URLs carry `?v=<mtime>`.
- **Client:** `web/app.js` (the shell) with `web/pages/` and `web/components/`, Preact + htm through an import map (`/vendor/*.mjs` served from `node_modules`), hash routing, polling for status. A page that throws shows its error in place (`PageBoundary`). Routes from before Phase 12 redirect (`redirectOf`): `#/inbox` → `#/work`, `#/queue` → `#/work/queue`, `#/assets` → `#/production`, `#/style` → `#/direction`, `#/history[/<id>]` → `#/settings/history[/<id>]`, `#/model/<id>` → `#/studio/model/<id>`, `#/rig/<id>` → `#/studio/joints/<id>`, `#/motions` → `#/studio/motions`, `#/export/<id>` → `#/ship/<id>`.

| Page | Purpose | Status |
| --- | --- | --- |
| Home (`#/`, Phase 12) | What needs you (requests, reviews, Claude's questions, QA fails, stale exports), the next steps with their recipe buttons, recent work, today's spend against the daily cap, runs in progress; the logo when there are no assets | Built (checked in a browser) |
| Direction (`#/direction`) | The style guide (below), the cameras per kind (read-only), the reference library | Built |
| Production (`#/production`) | A board of columns by stage (empty middle stages hidden), filtered by kind, references hidden unless ticked; each card's first next step with its button; New asset, New reference | Built (checked in a browser) |
| Studios (`#/studio`) | Model (pick an asset), Motions, Joints (pick a character), Character Studio (Phase 13) | Built |
| Work (`#/work[/queue\|runs]`) | Tabs: Waiting for you (the Inbox), the Queue, Recipe runs (each run's steps, where it waits with a link to answer it, its last note, Stop) | Built (checked in a browser) |
| Ship (`#/ship`, `#/ship/<id>`) | Each asset's stage, status and export state with what changed since; Export per asset; Export everything; Preview (the export preview below) | Built (checked in a browser) |
| Settings (`#/settings[/history[/<id>]]`) | Budgets (per day and per session, USD), notifications, then the Dashboard below; a History tab | Built (checked in a browser) |
| Asset tabs (`#/asset/<id>/<tab>`, Phase 12) | Below the viewer: Overview (stages, next steps, recipes, QA's stored result with Fix this, references), Directions (each direction's still, flips, recipes, candidates), Animations (source, missing directions, Add an animation, Fix a loop), Model and rig (the Model card, the rig, recipes), Finishing (effects and variants with on/off and Preview; normal map, collision, pixelate, cut-out), Export (state, Export, preview, Audit), History. References and mockups have Overview and History only. A stage pill by the title; Fix this beside each issue of Run QA too | Built (checked in a browser) |
| Character Studio (`#/studio/<kit>`, Phase 13) | Left: bodies and each slot's parts with thumbnails (tick to wear, click to select). Middle: a villager drawn on a canvas from the body frames, anchors and part images (z order, clips, offsets), any animation and direction, Play, Roll, onion skin, the anchor's cross, a scrubber with each frame's head. Right: the selected part's z per direction and offset (saved), its slot, clips, tints and under-hat part. Below: the matrix of parts × directions flagged from the last sweep, and the issues with Fix this. Actions: Add part (the recipe), Add animation (for a body), Track anchors, Sweep. A kit's Asset page has a Studio button and the Overview, Directions, Export and History tabs | Built (checked in a browser on the Recycling Centre's kit) |
| Dashboard (on Settings) | Session / all-time spend, caps, keys, balance bars (loaded on open, cached 60 s), recent jobs, cost ledger | Built |
| Inbox | Open and recent human requests | Built |
| Gallery (`pick` request) | Candidate grid, keys 1–n, note, submit or "none of these" | Built |
| Asset (also the `review` request) | Stage/animation/direction pickers, playback, onion skin, zoom, frame strip with contact ticks, click to place pivot/baseline/attachment points, fps/mode, save, re-normalise, QA, approve; candidate sets | Built |
| Assets | Thumbnail grid, "changed since export" marks | Built |
| Style guide | Palette swatches and `enforce`, references (add from `art/style/`, remove, make first), prompt prefix, negatives, notes, a sample prompt, the rest read-only | Built (checked in a browser) |
| Export preview (`#/export/<id>`, the "Atlas preview") | The last export played through the real packages, with scale, guides and collision | Built (Phase 10, checked in a browser): `ExportPlayer` from `web/ui/`, shared with the export widget, fed by `GET /api/assets/:id/export-preview` (`previewBundle`). **Export preview** on an exported asset's page opens it |
| Widget preview (`/widgets`) | A minimal MCP Apps host: run a free tool, see what the model sees, the widget in a sandboxed iframe, and a log of what it called and what it would tell Claude | Built (Phase 10, checked in a browser) |
| History | The latest 200 provenance entries, or an asset's (`#/history/<id>`, linked from the asset page), filtered by operation and text; ids are what `asset_revert` takes | Built (checked in a browser) |
| Mask painter (`mask` request) | The raw frame at an integer zoom with a mask overlay: brush (size), erase (or Alt), whole sprite, invert, all, clear; overlay opacity; note; submit | Built (checked in a browser) |
| Skeleton editor (`pose` request) | Each direction's still with its skeleton: drag joints, arrow keys to nudge, swap left and right, reset, play a motion on the unsaved pose; edited directions marked; note; save | Built (checked in a browser with real rest poses). Bone lengths aren't editable: `skeleton_animate` and the keyframe strip cover motions. |
| Joints (`#/rig/<asset>`, Phase 6) | **Edit joints** on a character: the skeleton editor without a request, saving at once (`web_pose`) and offering to queue a `pose` task per animation drawn from the old joints. Below it the **keyframe strip**: one motion, frame by frame on the pose on screen (key and contact marks), bone sliders that change or add a key at the selected frame, remove key, add a bone's track, frames, fps, mode, ground lock, copy as a new motion; Play uses the unsaved motion; Save replaces it on the skeleton and offers the redraw | Built (checked in a browser) |
| Queue | Queued for Claude (drag or arrows to set the order; tick a batch, give a budget, see its estimate and copy the prompt), Waiting for you, Drafts, Finished | Built (checked in a browser) |
| Task | Write and edit a task (kind, asset, scope, instructions, references, mode, cap, dependencies, a brief's animations), queue or cancel it, read and write the thread. The markup listed, **Mark up on the asset**, **Preview what Claude sees**. Once Claude has finished: the result, spend, linked requests, before and after (slider, onion skin, side by side, playing) with QA for the task's animation, Accept, Reopen with a note or with markup, or **Reject** (revert to the baseline, after a confirm). A blocked task shows the question or plan and takes an answer | Built (checked in a browser) |
| New asset brief (`#/new-asset`) | id, kind, description, canvas (sizes in use first, then common ones), directions, mirroring, the animations wanted (name, frames, fps, beats or a skeleton motion), references (each a task reference or a style reference), mode and cap. Creates the record now (free) and queues (or drafts) a `brief` task | Built (checked in a browser) |
| Asset page additions | **New task** from the current animation / direction / stage, and the frame when playback is paused. The markup tools beside V/H/Z: **Pin** (P), **Box** (R), **Arrow** (D, arrowhead optional), **Mask** (M), **Paint** (B), **Pick** (I); E or Alt erases. Mask and Paint switch to raw frames; onion skin shows both neighbours while painting; the style guide's palette as swatches. A side panel lists the numbered marks with their notes (a new mark's note takes the focus; Enter or Esc gives the keys back) and creates a task from them, or with `?task=` saves to that task or reopens it. **Edit joints** opens the joints page | Built (checked in a browser) |
| Point it out / Look (`annotate`, `look` requests) | The asset viewer opened on the request's frame: Pin, Box and Arrow with notes, sent to Claude; or Claude's marks over the frames with its message, closed with Got it and an optional note. Read-only once answered | Built (checked in a browser) |
| Inbox | Two lanes. **Waiting for you**: human requests, and tasks in `review` or `blocked`. **Queued for Claude**: queued and claimed tasks. Recent requests below | Built |
| History additions | A Task column linking each entry to the task it was done for | Built |
| References (Assets page, `#/new-reference`) | Assets split into game assets and **References and mockups**. **New reference** uploads images (free), optionally split as a sheet | Built (checked in a browser) |
| Reference and asset page additions | On a reference or scene: the **Images** card (each image's `ref:` name, labels editable on references, the assets drawn from it), **Cut out** in the markup panel (boxes on the raw image, or the mask, into a new reference, free), New task as kind `reference`, **New asset from this**; geometry, animation, QA and status are hidden on references. On other assets: the **Drawn from** card (standing references with thumbnails; add a reference or one image of it; remove). New asset lists the library to pick from (all of one, or single images) | Built (checked in a browser) |
| Model (`#/model/<asset>`, also the `model` request) | The asset's model in an orbit view. **Game view** snaps to the asset's camera (`style.views`, by kind and asset), which the page names. A ring of thumbnails, one per direction, rendered live. The source sprite over the render at its fitted view (onion skin or difference) to judge the fit. Front (yaw zero), scale and ground handles. **Render directions** (free) and **Redraw** (queues a task). **Box editor**: boxes, cylinders and spheres placed over the fitted view, snapping to each other and the ground | Built (checked in a browser on a real model). Built as: the orbit view (three.js, Orbit / Game view at the selected direction), the front (slider, ±90°, 180°), the ring (the asset's directions, `compass-16` or `yaw-32`, two rings past 8, drawn by the shared renderer), a lit preview whose light follows the mouse, the fit (onion skin or difference with the live overlap; fields; Save fit; Fit automatically), Render directions (preset, animation, output), Redraw… (a queued `regenerate` task), and the box editor (add, drag on the ground or Shift-drag up, fields, On the ground, On the one before, duplicate, delete, an Unseen colour; Save as the model). There are no on-canvas scale or ground handles: the fit's fields do that |
| Motions (`#/motions`) | The library's and the project's motions, with tags, source and licence. A 3D preview on a mannequin, and on a chosen character's projected skeleton in each direction. Trim, loop, mirror and speed. Drop BVH, FBX, GLB or VRMA files to import | Built (checked in a browser with imported Unity clips). Built as: a searchable list (loop, length, project or library, "not redistributable"), the mannequin playing it (play, scrub, eight directions, a camera pitch slider) drawn by the shared renderer, the chosen character's projected skeleton playing in each direction it has a rest pose in, over its still, nearer bones drawn last; trim, loop with a cross-fade, speed, mirror, face front, in place or not, tags, "save edits as"; Undo, Redo, Revert to original with the edits listed, and Delete (confirmed; the game's copy when both have one); and an import box (drop or choose files, into the library or the game; a taken id asks Replace it, Keep both as the next free id, or Skip). Phase 18: drag the mannequin to orbit it (yaw and pitch, the eight buttons snapping); Blend into another motion; Download VRMA; and Meshy's library (search, previews, queue up to ten for Claude) |
| Rig card (Model page, Phase 9) | The rig's source, joints and type; a motion (the library's, for humanoid rigs) or one of its clips playing on it in a chosen direction | Built (checked in a browser) |
| Asset page additions (Phase 10) | **Export preview** on an exported asset; per-frame attachment points drawn where they're held on the frame on screen (purple), the fixed ones green | Built |
| Asset page additions (3D) | A **Model** card (thumbnail, source, fit IoU, Open). The joints page's motion picker lists 3D motions too | The Model card (source, front, fit, Open; no thumbnail) and a **Model** button are built (Phase 7); the joints page's motion picker lists 3D motions after the skeleton's (Phase 8), and New asset's brief offers them as "3D motion" |

The report card on the Model page (Phase 14) and the assistant's panel, Run the queue now and the Art review card (Phase 15) are described with their phases in §12.

---

## 12. Phases

| Phase | Scope | Gate | Status |
| --- | --- | --- | --- |
| 0 | Scaffold, project/style/asset model, PixelLab characters + animations, import, normalise, mirror, contact sheets, export + preview | A PixelLab walk cycle plays in a real game through `content-manager` + `sprite` | **Gate passed** (1 Nov 2026), in a webpack build of `template-game`. |
| 1 | Ludo + OpenAI adapters, routing by `render`, SQLite job queue, budgets + cost ledger, `usage_report`, `quantise_palette`, `qa_walk_cycle`, web app (Dashboard, Inbox, Gallery, Asset), `human_pick` / `human_review` | One pixel and one painted character exported without hand-editing | **Gate passed** (1 Nov 2026): a PixelLab and a Ludo character, and an OpenAI prop, exported with no hand-editing and played in a game. |
| 2 | Background removal, layer decomposition, object extraction, mask painter, deterministic variants, collision shapes, tilesets + tile-map export | Mockup → separated, exported props | **Built** (29 Oct 2026): Replicate adapter, `decompose_layers`, `extract_objects`, `human_mask` + mask painter; effects, variants, palette swaps, collision shapes; tilesets and tile-map export. The first live PixelLab tileset passed QA. **Gate passed** (1 Nov 2026): a real mockup split by Replicate, with four props and the background plate playing in a game. |
| 3 | Skeleton format + editor, templates (`walk-8`, `run-6`, `idle`), `animate_from_skeleton`, `animate_from_keyframes`, skeleton overlay in QA | Two different characters share one walk animation and both pass QA | **Complete** (1 Nov 2026). Gate passed live, with two characters sharing one walk; `human_pose`, the skeleton editor and skeleton QA are built. `animate_from_keyframes` was built in Phase 1. |
| 4 | Runtime cut-out skeletal animation via `@basementuniverse/animation`, normal maps, 2D → 3D proxy rotation | A cut-out character walks in a real game; a rotated character's directions line up | **Complete** (1 Nov 2026; confirmed 14 Nov). The cut-out half of the gate passed in a game. The rotation half was judged by eye on one live character: details and scale agree between directions, so the directions line up, but no style keeps a painted look, so `proxy` works and isn't the default (§9.2). `normal_map` has its `depth` method. Every step is built, tested and in the guide; what's left are ideas, not gaps. |
| 5 | Task queue: the task format (§6.7), `task_*` tools, the `complete-queued-tasks` prompt, Queue and Task pages, New task from the Asset page, Request changes → task, cost estimates, per-run and per-day budgets | Tasks queued in `atelier web` with no conversation running are done by one prompt, within its budget; one is accepted, one reopened and finished in a second run | **Built** (14 Nov 2026). Every step, offline-tested (13 task tests, 360 in all) and the pages checked in a browser. The gate needs a live run with Claude and provider credit. |
| 6 | Visual tasks: annotations, masks and paint-overs on frames, `edit_image { paintover }`, pose and motion tasks, the new-asset brief, before/after review with one-click revert, `human_annotate`, `annotate_frames` | A paint-over fix, a pose change and a brief with a reference image, queued and done with no words beyond the prompt, then accepted (or reverted) in the web app | **Built** (15 Nov 2026). Every step, offline-tested (11 more tests, 371 in all) and every page checked in a browser. The gate, and the live paint-over comparison of OpenAI and Ludo, need a live run with Claude and provider credit. |
| 7 | 3D models and views: the game's camera as numbers (`style.view`); one renderer for the web app and for tools; image → 3D through fal (TRELLIS.2, Hunyuan3D, SAM 3D Objects) beside Ludo; fitting a model to the view its sprite was drawn at; the Model page (orbit, game view, direction ring, box editor); renders into any number of directions (direct, pixelated or redrawn); normals from the model | The baler re-angled to the Recycling Centre's camera and accepted next to the original; one car image → 32 directions that agree in shape and size, driven round the game | **Built** (16 Nov 2026), offline-tested (427 tests) and the Model page checked in a browser. The step 1 spike and the gate need fal credit and a live run. |
| 8 | 3D motions: the motion format and a library shared by every game; importers (BVH, FBX, glTF/VRMA, Meshy's library, SMPL-H); a 3D body per character; projection to PixelLab's keypoints with depth order; cut-outs from 3D motions; a mannequin video for Ludo's transfer motion; the Motions page | `hero` and the goblin each get a library walk and a slash across the body in 8 directions, drawn by PixelLab and passing QA; a painted character gets the slash through Ludo; a cut-out of the slash plays in the game | **Built** (17 Nov 2026), offline-tested (453 tests), the Motions page checked in a browser. The gate needs a slash motion, PixelLab and Ludo credit, and a live run. |
| 9 | Animated 3D characters: character → model → auto-rig (Meshy, Tripo, Ludo); library motions played on the rigged model locally; frames per direction (direct for pre-rendered and pixel styles, or the character's own render as Ludo's motion video); normals per frame; quadrupeds | A pre-rendered (or pixelated) character with walk, run and an attack in 8 directions, normals included, plays in the game; a quadruped walks | **Built** (17 Nov 2026), offline-tested (468 tests), the Rig card checked in a browser. The gate needs Ludo credit (rig, clips) and a live run. |
| 10 | MCP Apps: host check, `ui://` resources and their build, frame viewer, candidate picker, review card, queue plan, spend meters, export preview; text fallback kept | Variations picked, reviewed and previewed inline in Claude Desktop with no browser; the same flow still works where widgets don't render | **Built** (17 Nov 2026), offline-tested (483 tests), every widget checked in a browser through the widget preview host. The gate needs Claude Desktop. |
| 11 | Quick fixes: Ludo durations per model, retries that change something, the seam in the same retry, contacts from the motion, stale tool schemas, both hands; a camera per kind of asset; a whole-turn fit when needed; the logo | The car's Model page draws it at 55° and fits its `w` still above 0.9 IoU; a carry-walk from a loop under 3 s passes QA with no hand redraws | **Built** (24 Nov 2026), offline-tested (517 tests), the Model page, header and empty states checked in a browser. The gate needs the Recycling Centre's car and bodies, Ludo credit and a live run. |
| 12 | Workflow spine: the client split into pages, asset stages, next steps, recipes (buttons and MCP prompts), the playbook, the web app rebuilt as Home, Direction, Production, Studios, Work, Ship; the Asset page in tabs; QA → task; notifications | Every Recycling Centre asset at the right stage; a new prop and a new animation made without typing a tool name | **Built** (25 Nov 2026), offline-tested (533 tests), every page checked in a browser on a scratch project, where a new prop went from its record to an approved export through the web app alone. The gate needs the Recycling Centre and a live run. |
| 13 | Character Studio: kits (bodies, head, slots, parts, rules, tints), anchor tracks from the rig, head lock, z-order and occlusion, Add part, posed stills, the combination sweep, the Studio page, kit export | The Recycling Centre's villagers drawn from a kit export, `people.py`'s head finding deleted, 100 random villagers passing the sweep | **Built** (25 Nov 2026), offline-tested (541 tests), tried on a copy of the Recycling Centre's art and the Studio checked in a browser on it. The gate needs five part views redrawn (paid), the game wired to the export and `people.py` removed. |
| 14 | Model pipeline v2: direction audit, model sheets, a tournament of models scored against every still, the report card, Blender as a render engine, and what Phase 7 left undone | The car in 32 directions at 55°, 0.9 IoU against its stills, replacing `render_glb.py`; the baler re-angled and accepted | **Built** (25 Nov 2026), offline-tested (554 tests), the car audited, scored and rendered by both engines on a copy of the Recycling Centre's art, and the Model page checked in a browser on it. The gate needs the car's 32 directions in the game, and fal and Ludo credit for a tournament. |
| 15 | The assistant: a chat panel on every page (the Anthropic API, Atelier's tools in-process), `qa_review`, `atelier work` and Run the queue now | "A fox mascot that waves" from words to an approved export within $2; a queue run with no conversation open | **Built** (26 Nov 2026), offline-tested (565 tests) against a fake Messages API and a fake Claude Code; the panel, Run the queue now and the settings checked in a browser with a scripted fake. The gate needs an Anthropic API key, provider credit and Claude Code signed in. |
| 16 | Direction memory and templates: standing notes, lessons from accepted tasks, task templates | — | **Built** (26 Nov 2026), offline-tested (573 tests), the Overview, Direction, Task and New task pages checked in a browser. |
| 17 | Tiles and scenes: chained tilesets, a tile picker, `/create-tiles-pro`, scene layouts as map layers, matting, the layer picker in the web app, scenes in 3D, tiles from models | — | **Built** (26 Nov 2026), offline-tested (582 tests) against fake PixelLab, fal and Replicate APIs, the Tiles tab and the scene card checked in a browser. Tiles pro, chaining by base tile id and SAM 3D with several masks haven't run live. |
| 18 | Motion and animation: blending, video → motion, VRMA out, Meshy's catalogue, orbiting the mannequin, clip candidates, stride-skipping loops, `/interpolation-v2`, re-posing, 2D quadrupeds | — | **Built** (27 Nov 2026), offline-tested (599 tests) against fake fal, PixelLab and Ludo APIs, the Motions page checked in a browser. None of the new provider calls has run live. |
| 19 | Finishing, cut-outs and export: collision per direction, hit flashes on chosen frames, held items and attachment points on cut-outs, normals for parts, held items from a model | — | **Built** (27 Nov 2026), offline-tested (607 tests), the Finishing tab, the export preview and a cut-out holding a sword checked in a browser. All local: nothing paid. |
| 20 | Widgets, round two: painting and posing in the conversation, `look` and `annotate` widgets, fullscreen, elicitation | — | **Built** (27 Nov 2026), offline-tested (616 tests), every new widget and full screen checked in a browser through `/widgets`. All local: nothing paid. |
| 21 | Provider endpoints not yet used: PixelLab's `style_character_id`, objects and style endpoints; Ludo's spritesheet edits, upscale and directional sheets; pixel Directional Sprites; Meshy and Tripo directly | — | **Built** (27 Nov 2026), each endpoint tried live first (60 PixelLab generations, 27 Ludo credits), offline-tested (635 tests). Objects, pixel Directional Sprites and Meshy / Tripo directly tried or checked and not built. |

### The Phase 1 gate (passed 1 Nov 2026)

All on scratch projects, for $0.04 of OpenAI, 16 Ludo credits and 1 PixelLab generation in the final round:

1. **PixelLab pixel character:** the Phase 3 gate's `hero` and `goblin` went through generate, animate, normalise, QA and export, with `sources/` checked against §9.1.
2. **Ludo painted character:** generate, rotate, animate, normalise, QA, export. It found the backwards `camera_rotation` (§9.2). Set `budgets.usdPerUnit["ludo:credits"]` from your plan's price; it's still unset, so credits count as $0 against `perSessionUsd`.
3. **OpenAI painted prop:** found that transparency has to be asked for in the prompt (§9.3). Token costs were read from the response; checking them against the usage page needs the dashboard.
4. **In a game:** a copy of `template-game` loaded the merged content list unedited and played everything at 60 fps.

Real responses are in `test/fixtures/` and read by `test/fixtures.test.ts`.

The painted `walk/w` in that run predates the rotation fix, so it faces the wrong way: the character generated in a test project has the same fault.

### Phase 1 leftovers (not needed for the gate)

~~The Atlas preview page; per-frame attachment point keyframes.~~ Both built with Phase 10: the web app's Export preview page, and `attachment_keyframes` (§10), which also does Phase 3's "per-frame attachment points from the skeleton" by following a joint. Editing keyframes by dragging on the asset page isn't built: they're set through Claude, and the page shows where each is held.

### Phase 2

1. ~~Replicate adapter (`qwen/qwen-image-layered`, matting) behind the same `Provider` interface.~~ Built.
2. ~~`decompose_layers` / `extract_objects`, then `human_mask` (mask painter page writing white = change masks for `edit_image`).~~ Built.
3. ~~Deterministic variants (`palette_swap`, `outline`, `drop_shadow`, `hit_flash`, `silhouette`), `collision_shape`.~~ Built.
4. ~~Tilesets (PixelLab `/create-tileset`, Ludo tiles) and tile-map export (`TileDefinition[]`), checked against `tile-map`'s source.~~ Built.

**The Phase 2 gate passed** on 1 Nov 2026, in a scratch project (SETUP.md §7c, §9.4). OpenAI drew a 1536×1024 painted tavern, Replicate split it, and `extract_objects` cut `barrel`, `chest`, `stool` and `table` at `scale: 0.25`. All four got `pass` from `qa_report` and exported with no hand-editing. In a webpack build of `template-game`, `content-manager`, `texture-atlas` and `sprite` loaded them unedited and drew them over the model's background plate, at the places they stood in the mockup, with no errors. The run changed `extract_objects`' defaults and added detail restoration, the rate limit wait and the dropped layer warning; `test/fixtures/replicate-layers.json` is a real response.

**Before the credit arrived:** a tavern mockup from OpenAI ($0.013) matted by Ludo's background removal, then `extract_objects`. The matte was clean, but the table and stool touch, so they came out as one object: at alpha 200 they still do, and so no threshold helps. That also read as "background" at the default `maxShare`, which is why the message now says to raise it. So a flat matte can't replace the layer split: it only works where objects are apart. The real split then separated exactly those two.

**Ideas noticed while building 4:** chaining tilesets so a shared terrain matches (PixelLab's `lower_reference_image` / base tile ids: water→sand then sand→grass); a tile picker page for setting fields such as `solid`; `/create-tiles-pro` for hex, isometric, roads and building kits; placing a scene's extracted props on a tile-map object layer at their mockup positions.

**Ideas noticed while building 3:** per-direction or per-animation collision shapes (an attack's reach box); hit flashes for just the frames the game shows them on, to keep sheets small; showing effects and variants in the web app's asset page, with toggles.

**Ideas noticed while building 1–2:** a layer picker page (choose which layers/objects to keep before extracting); keeping each prop's position in the scene (from the provenance note) for rebuilding the layout as a tile-map object layer; matting a fully opaque mockup with `remove_background` before `extract_objects` when layers aren't wanted.

### Phase 3

1. ~~Skeleton format, motion templates, retargeting, `skeleton_create`, `skeleton_animate`, `skeleton_render_guides`.~~ Built.
2. ~~`skeleton_estimate` and `animate_from_skeleton` on PixelLab's `/estimate-skeleton` and `/animate-with-skeleton-v3`.~~ Built.
3. ~~`human_pose` and the skeleton editor page.~~ Built.
4. ~~Skeleton QA, and the painted route.~~ Built (§7, by limbs: joints alone can't tell). The painted route is `animate_transfer_motion`, on Ludo's presets (§2, §9.2).

**The Phase 3 gate passed** on 1 Nov 2026 (§9.1): `hero` and a chibi goblin share one `walk`, and both get `pass` from `qa_report` with at most 1 px of contact-frame drift. Both exports play through the published `content-manager`, `texture-atlas` and `sprite`. It took 52.7 generations in all, including the goblin, a full redraw after `walk-8` was evened out, and redraws of single directions.

What the pass rests on: QA changed during the run, in both directions. It got stricter (a near-identical step anywhere in a loop is flagged), and laxer for skeleton animations only (silhouette area 25% instead of 15%, and sway judged against what the motion asked for). The evidence for each is in §7. The frames were only checked in contact sheets and previews in this scratch project: they haven't been dropped into a game, and the known fringe pixels on `hero` `w` frame 8 (§9.1) remain.

Skeletons already saved in a project keep their old motion: `skeleton_animate { template: 'walk-8' }` refreshes one, and every direction then needs drawing again.

Estimates were good on all eight live views, so the editor is a small one: dragging a joint is the repair for a rare bad estimate, not the normal path.

**Ideas noticed while building 1–2:** quadruped skeletons (PixelLab's joints stay humanoid, so `templateId` only sets depth; a `quadruped` bone set with its own gait would map onto them); per-frame attachment points from the skeleton (a sword follows the hand, solving Phase 1's "per-frame keyframes" for free); PixelLab's `/interpolation-v2` as a second `animate_from_keyframes` provider.

### Phase 4

1. ~~Cut-out export: parts on bones, baked `MultiAnimation` options, `CutoutSprite`, preview.~~ Built. A cut-out character walks in a webpack game through `content-manager` and the real `animation` package.
2. ~~`normal_map`, local, then `method: 'depth'`.~~ Built. Depth was tried on three real sprites against the bevel before anything was built, and clearly earned it (§7).
3. ~~2D → 3D proxy rotation.~~ Built, as `generate_rotation { method: 'proxy' }` on Ludo's Directional Sprites, not a new tool, and **not the default**: checked by eye on one live character (§9.2), it keeps details and scale between directions, but no style keeps a painted look and it doesn't widen the side view, while `/assets/sprite/rotate` is better than it first seemed from a large image, though not reliably on diagonals. `plain_3d` from a `prop` model built straight from the painted image is the closest route. It cost 38.5 credits to find out. Fixture tests hold the real responses.

**Follow-ups from 3:** `animate_transfer_motion` is built, as the painted route for shared motions (§9.2); `/assets/sprite/directional` would add rotations and a walk from one model. Try a pixel source and pixel styles. `budgets.perSessionUnits` resets with each process, so a cap holds only as long as one server runs; the live run lowered it by hand between scripts.

**Ideas noticed while building 4:** attachment points on cut-outs (a held sword as one more part, on the hand's bone); blending from one motion to the next; per-frame attachment points from the same baked tracks; a lit preview page with a light that follows the mouse; normals for cut-out parts.

### How you work with Atelier today (analysis, 14 Nov 2026)

Today there are three ways to drive Atelier:

1. **You → Claude, in words.** Anything that costs money or needs judgement starts with a message, which Claude turns into tool calls. Claude writes the prompt, picks the provider and settings, normalises, runs QA and reports back, one conversation at a time.
2. **Claude → you, through requests.** `human_pick`, `human_review`, `human_mask` and `human_pose` write a `hum_…` row and return a URL. Claude opens it in the built-in browser and calls `job_wait`. The person submits, and the server applies the result. Only Claude can start one of these: the mask painter and the skeleton editor can't be reached any other way. (Phase 6 changed this: see below.)
3. **You → files, directly.** The Asset and Style guide pages change the pivot, baseline, attachment points, fps, mode, contacts, status and style wording, and can re-normalise and run QA. All of that is free, immediate and recorded in provenance, with or without a conversation (`atelier web`).

**What's missing:**

- **You can't hand Claude visual feedback unless it asks for it.** A problem you can see has to go into words ("the staff pops in on frames 3–5 of w, n and nw"), and Claude then has to find those frames again. That's slow and loses detail. The tools that would show it exactly (mask, pose, a pointer) are only open while Claude is waiting.
- **Feedback given with no conversation waiting goes nowhere.** Notes for Claude can only be written in a review request. If you answer one after the conversation has stopped waiting, Request changes still stores `reviewNotes` and sets the status to `draft`, but nothing picks the notes up. Outside a request, the Asset page has nowhere to leave notes at all.
- **Work is serial.** You can't look through a game's assets, line up a session's worth of changes, and hand them over in one go.
- **The chat → browser → chat round trip** happens for every pick and review. The QA logs show it going wrong (a review link that never appeared, a review waiting on another project's port). The registry and Inbox fixed those, but every pick still needs the hop.
- **Cost is only visible after it's spent,** unless you ask first. Budgets are per process, so a cap holds only while one server runs (Phase 4 follow-ups).

**Principles for Phases 5–7:**

- **Every action goes one of three ways.** If it's free and deterministic, the web app applies it now, as it already does. If it needs judgement or money, it becomes a task for Claude. If Claude needs you, it becomes a human request, as today. The UI never queues what it could do at once. For example, moving joints is applied straight away, and only the redraw is queued.
- **Tasks carry pictures, not only words.** Annotations, masks, paint-overs, poses and references all travel with the task, and `task_get` draws them, so Claude sees what you saw.
- **You choose the autonomy and the spend.** Autonomy is set per task (`policy`), and spend per task and per run (the prompt's budget).
- **Nothing is lost or left hanging.** Claims expire, baselines make every result revertible, and provenance points back to the task.
- **Widgets add to the tools; they don't replace anything.** Every tool keeps its text and image results, and the web app keeps working in hosts that don't render MCP Apps.

### Phase 5: the task queue

**Built 14 Nov 2026.** All five steps below, as designed, with these choices made while building:

- Tasks are files, checked in (§2 "Tasks"); `rev` refusals are HTTP 409 in the web app. Claims, baselines and before/after snapshots are as §6.7 says.
- **Estimates** key the ledger by job kind (joined through `gen_id` to `jobs`), not by the ledger's `op`, which is sometimes the tool's name and sometimes the job's kind. Cost per direction is a row's amount over the distinct directions of its jobs. The work behind a task kind is a guess for pricing only (an edit is one job per frame in scope; regenerate is an animation per direction, or a still plus rotations; animate and pose an animation per direction, pose on PixelLab; variations four images; a brief a still plus rotations). List prices are the ones documented in §9 (Ludo's credits, OpenAI's per-image figures, Replicate's table, PixelLab's skeleton animations); others say "unknown". The provider is the one that drew the asset before, else the routed one.
- **The run budget** lives on the `Project` (one session) and starts when `task_list` gets `budgetUsd`; calling it again with the same budget doesn't restart it. `task_claim` refuses a task whose estimate won't fit; `assertBudget` refuses any paid call past it. Tasks without a USD figure (credits with no `usdPerUnit`) are listed as unpriced.
- **Request changes** with nobody waiting creates the task always, queued (§2).
- The Queue page copies plain words ("Using Atelier, complete the queued tasks … within a budget of $2.") rather than the prompt's name, since not every client lists MCP prompts.

**Not live-tested yet:** the gate below needs a Claude conversation working a real queue with provider credit.

**Steps:**

1. **Format and storage.** The schema in §6.7, `Project.tasks()` IO (atomic writes, the `rev` check), claims with pid liveness, and `task` on provenance entries and ledger rows (a new ledger column, migrated).
2. **Tools and prompt.** The `task_*` tools, the `complete-queued-tasks` MCP prompt, and server `instructions` that describe the queue, so "complete any queued tasks" works without the prompt too.
3. **Web app.**
   - The Queue and Task pages, and the two-lane Inbox.
   - **New task** on the Asset page, filled in from the animation, direction and frame you're looking at.
   - **Request changes.** If a conversation is still waiting on the review request (`job_wait`), it works as now. If nothing is waiting any more, it also creates an `edit` task with your notes, scoped to the asset, so the feedback is picked up. Telling the two apart needs `job_wait` to mark the request as watched while it polls.
4. **Estimates.** `estimateCost(op, provider, shape)` is the median of recent ledger rows for the same op and provider, scaled by directions × frames where the unit is per image. It falls back to list prices (OpenAI's table, `REPLICATE_PRICES`) and then to "unknown". It is shown per task and per batch, and always labelled as an estimate.
5. **Budgets that outlast a process.** `budgets.perDayUsd` and `perDayUnits` are summed from the ledger, so they hold across restarts. The prompt's `budgetUsd` caps one run. A run stops submitting once the next task's estimate would go over, and says so.

**Processing protocol** (the text of the prompt, roughly):

1. **Plan.** Call `task_list`. Order by the queue's order, then age. Respect `dependsOn` and skip claimed or blocked tasks. Add up the estimates. If the batch is over budget, say which tasks fit, and do those.
2. **Work.** For each task: `task_claim`, then `task_get` and look at the images, then do the work with the normal tools, then normalise, QA, and `task_complete` with a summary.
   - `candidates`: stop at a pick request linked to the task.
   - `plan`: write the plan and the estimate, then set the task `blocked`.
   - **A question:** `task_update` → `blocked`, then move on. Don't ask in chat mid-run, because you may not be there.
   - **Batching:** submit every task's provider jobs first, then collect. Rate limits (Ludo's waits of several minutes) then overlap instead of adding up.
3. **Report.** Say what's waiting for review, what's blocked and why, and the spend against the budget. Give the Queue page URL.

**Gate:** On a scratch project, with no conversation running, queue three tasks in `atelier web`: a regenerate with notes, an animation to add, and a `plan` task. One "complete queued tasks" prompt with a budget does the first two within it and writes a plan for the third. You accept one result and reopen the other with a note, and a second run finishes it. Every generation in History links to its task.

### Phase 6: visual tasks

**Built 15 Nov 2026.** All six steps below, with these choices made while building (§2 "Visual tasks"):

- **Markup lives in the asset viewer.** There's no separate annotation editor: the viewer's tools gained Pin, Box, Arrow, Mask, Paint and Pick, so markup has the same zoom, pan, playback and onion skin. With no task it makes one (scope from the marked frames); `#/asset/<id>?task=<id>` saves to that task, or reopens it when it's in review. `MaskPainter` (the `mask` request) and the asset viewer share the paint-layer code (`makeLayer`, `strokeLayer`, `fillMask`, `maskDataUrl`) rather than one component, since the request page has a fixed zoom and no playback.
- **Masks and paint-overs are on raw frames,** whatever the scope's stage, because `edit_image` changes raw frames. Picking Mask or Paint switches the viewer to raw on the same frame. One of each per task; painting another frame moves it there after a confirm.
- **`edit_image { paintover }`** lays the paint over the frame (alpha over), grows the painted area by `grow` px into the mask (default about 3% of the longer side, at least 2), joins a given mask, and adds a sentence to the prompt asking for the area to be redrawn cleanly in the sprite's style with the paint's shapes and colours. Which provider keeps the style better, and the right grow, are open until a live run (§14).
- **Joints and motions** are edited on `#/rig/<asset>`: the skeleton editor (`PoseEditor`, no longer tied to a request) and the keyframe strip. Saving applies at once (`web_pose`, `web_motion`, untagged), and the redraws are queued as `pose` tasks, one per animation, only when you click **Queue the redraw**. The strip shows linear values on its sliders; the server eases them as before. A slider's range covers its track's values, since angles can pass ±180.
- **New asset** creates the record with `Project.createAsset` and a `brief` task (`brief.animations`), task references in `refs/`, style references in `art/style/refs/` (`attachments.styleReferences`). Everything is validated before the asset is created, so a refused brief leaves nothing behind.
- **Reject** reverts each distinct baseline generation, sets the task `cancelled` with `result.reverted` and a thread entry, and lists what it couldn't put back: parts with no generation (imported or hand-made frames), what a generation also restored outside the scope, and animations the task added.
- **`human_annotate` and `annotate_frames`** are request kinds `annotate` and `look`, both answered on the asset viewer. `annotate_frames { fromQa }` boxes the stray specks `qa_report` finds (exact positions, from `visibleStrays`), and the sprite on the first flagged frame of a part with another warning.
- **File URLs are versioned** (`?v=<mtime>`), so a frame changed by Reject, a re-normalise or a run shows without reloading the page.

**Not live-tested yet:** the gate below, and the paint-over comparison in step 2.

**Steps:**

1. **Annotation layer.** Pins, boxes and freehand strokes or arrows, each with a note, on the asset viewer (same pan and zoom, with shortcuts that sit beside V/Z/H). A frame-range and direction picker covers notes like "frames 3–5, and the same in n and nw". `task_get` draws the annotations back as numbered overlays.
2. **Mask and paint.** Move `MaskPainter` out of the request page into a component that tasks use too. Add a paint brush with the style guide's palette as swatches, an eyedropper, layer opacity, and onion skin of the neighbouring frames while painting. Then build `edit_image { paintover }` and try it live on OpenAI and Ludo: record which keeps the style, and how much the mask should grow.
3. **Poses and motions.**
   - The skeleton editor opens from the Asset page. Saving applies the joints straight away (free, as `human_pose` does), then offers to queue a `pose` task for the animations its `redraw` list names.
   - A keyframe strip edits one motion (the "keyframe timeline" from the original plan) through `setMotion`, then offers to queue the redraw.
4. **New asset brief.** The record is created at once, with canvas presets taken from existing assets and references dropped into the task's `refs/` (or `art/style/refs/` for style references). The animations wanted are given as name, frames, fps and beats, or as a skeleton motion. The generation is queued as a `brief` task.
5. **Reviewing results.** A task in `review` shows before and after for its scope (a slider and onion skin), playback and the QA result. **Accept**, **Reopen** (a note, plus annotations), or **Reject**, which reverts to `baseline` with `asset_revert`.
6. **Both directions.** `human_annotate` lets Claude ask you to point at something. `annotate_frames` lets Claude, or `qa_report`'s flags, draw on frames to show you.

**Gate:** On a real character, queue a paint-over fix and a pose change → redraw, plus a new-asset brief with a reference image. One "complete queued tasks" does all three with no other words. All three are then accepted in the web app, or one is reverted with one click.

### Reference images (built 15 Nov 2026)

Asked for after Phase 6: split reference images into layers, cut props or characters out of them by pointing, draw variations of what was cut out (trees, bushes, flowers) or the same character in other directions and poses, and draw sprites from those, as queued tasks or in a conversation. Built as listed in §10 and §11, with these choices:

- **References are assets** (§2 "References"), so the viewer's Box and Mask tools, tasks, history and revert needed no new machinery. Layers already worked on any asset with an image; `decompose_layers` on a reference works as on a scene.
- **Images are kept as drawn.** Generated images are trimmed to what's visible (with a 3% margin) and centred on one canvas, so the viewer, onion skin and marks line up. A bigger image added later grows the canvas and re-centres the rest, which moves existing marks; nothing depends on that yet.
- **Separate images by default.** A sheet is one request and keeps a set more alike, but its figures are smaller and a split can fail (figures that touch, a busy background). Both are offered; the default can change after a live comparison.
- **Prompts** put the subject (the source's description) first, then what each image shows ("the same character as in the input image, side view, facing left, standing in a neutral pose, full body, keeping its design, outfit, colours and proportions exactly"), then the style guide, as `buildPrompt` does everywhere.
- **PixelLab characters take one picture**, so `generate_character` from several references uses the image labelled `s`, `south`, `front` or `down`, else the first, and says which.
- **Free in the web app, paid through Claude.** The web app's Cut out is `reference_extract` with no clean-up; anything paid goes through a task.

**Not live-tested yet:** how well OpenAI and PixelLab keep a character across a turnaround and poses from one cut-out, whether sheets come back with figures apart often enough to split, and the redraw clean-up on a partly hidden object.

### Ideas noticed while scoping 5–7

- **Standing direction notes.** Notes pinned to an asset or to the style guide ("the staff is always in his right hand") that go into every prompt for it. Accepting a task could offer to keep its lesson as one.
- **Task templates.** Saved instructions you reuse, such as "our walk: 8 frames, contacts 0 and 4, these beats".
- **Unattended runs.** The prompt run nightly with a budget, by a scheduled Claude session that can reach the local server or by Claude Code's non-interactive mode behind an `atelier work` command. Results wait in the Queue for review.
- **Run now** in the web app, for tasks that need no judgement (a masked edit with its instruction written), through `runOp` with no Claude involved. Only once the per-day budget is in place.
- **Browser notifications** (the Notification API) when a task reaches `review` or `blocked` while the web app is open.
- **QA → task.** A "fix this" button next to each `qa_report` issue on the Asset page, which queues a task scoped to the flagged frames with the issue as an annotation.
- **Elicitation.** MCP elicitation for small confirmations, such as a budget. Hosts support it unevenly, so nothing should depend on it.

### 3D: feasibility study (15 Nov 2026)

Asked for on 15 Nov 2026 as two "moonshots":

1. **3D skeletal animation for 2D sprites.** Motions in 3D, from an offline library shared by every game (and per game), projected through the game's camera into any of 4 or 8 directions, perhaps with a simple 3D body round them as a template for drawing.
2. **3D models from sprites.** Detect a sprite's perspective, fit a simple 3D model (cuboids, for the Recycling Centre's baler), texture it, rotate it in the web app, then render it down or redraw it from the render. The Recycling Centre's cars need 32 directions that agree in shape and size, which redrawing directions one by one hasn't managed. A model would also give relighting and normal maps.

**Verdict: both are feasible now, in most of what was asked.** Almost every hard part is already a hosted model or something Atelier has built. Each feature has one part that is a real research risk:

| Part | Feasible? | How |
| --- | --- | --- |
| A motion library shared by every game | Yes, plain engineering | JSON motions on VRM humanoid bones (§6.8), imported from BVH, FBX and glTF/VRMA. Sources with usable licences exist (below). |
| Projecting a 3D motion into any direction | Yes, and it slots into what's built | It replaces §6.6's side-view-only motions with real 3D: arms swing across the body, the body turns, depth order changes mid-swing. The output is the same 18 keypoints PixelLab's `/animate-with-skeleton-v3` already draws from, which passed the Phase 3 gate. |
| A body round the skeleton as a drawing template | Yes for painted styles; to be tried | A mannequin rendered from the motion, sent as the `video` of Ludo's transfer motion (built, §9.2), which accepts a video URL instead of a preset. For pixel art the keypoints route is better. |
| Image → 3D model | Yes: hosted and cheap | TRELLIS.2, Hunyuan3D, Tripo, Meshy and SAM 3D on fal.ai, plus Ludo's `prop` and `hero` (built). $0.02–1.10 a model. |
| Detecting the sprite's perspective | Yes | SAM 3D Objects returns the object's rotation, translation and scale relative to the camera, and the camera pose. Without it, fitting by rendering and comparing silhouettes is local and free; Atelier's `measureYaw` already does the yaw half. |
| A simple model made of primitives | Partly | Fitting primitives to a single image automatically isn't solved and hosted. PrimitiveAnything (Tencent, SIGGRAPH 2025, open source) fits primitives to a *mesh*, and Hunyuan3D-Part segments a mesh into parts with boxes, but both are self-hosted only. The practical route: generate a mesh (more faithful than boxes anyway), and offer a box editor in the web app for hard-surface props where simple, exact geometry is wanted. |
| Rotating it in the web app | Yes | three.js through the import map, as Preact is loaded: no build step. |
| Rendering it down directly | Yes | Exact silhouettes and one scale for every direction, which is exactly the cars' problem. It looks 3D: right for `prerendered-3d`, and for pixel art after `pixelate` and the palette (pre-rendered sprites are a classic route). Phase 4 found that 3D renders don't keep a painted look. |
| Redrawing from the render in the game's style | **The research risk** | Edit models now take structure as input. Qwen-Image-Edit-2511 (on Replicate, already a provider) takes several images, and depth, edge and keypoint maps; OpenAI's edit model takes several images. Whether 32 redrawn directions stay consistent with each other is untested. Mitigations: redraw at low strength, several directions in one image, and QA of each redraw's silhouette against its render. |
| Relighting and normal maps | Yes | A normal pass from the model is exact for rendered frames, and close for redrawn ones (checked by silhouette first). |

A cheaper, 2D-only option for re-angling a single sprite like the baler should be compared first: camera-angle LoRAs for Qwen-Image-Edit change a picture's camera by prompt (fal: `fal-ai/qwen-image-edit-2511-multiple-angles`, 96 camera positions; the 2509 version is $0.035 a megapixel). There's no model and no guarantee between directions, but it's one call.

**What's new since Phase 4.** Phase 4's proxy rotation used Ludo's Directional Sprites, where Ludo renders and styles the model: 8 named directions, Ludo's cameras (`low` was the closest to a three-quarter sprite) and styles that repaint the art. Phases 7–9 keep the model and **render it in Atelier**: any yaw (32 directions are no harder than 8), the game's exact pitch, orthographic or perspective, one scale for every direction, depth and normals for free, and a choice of what happens to the render afterwards.

**Motion sources** (checked 15 Nov 2026):

| Source | What | Licence | Use |
| --- | --- | --- | --- |
| CMU Graphics Lab | About 2,600 mocap clips (BVH, ASF/AMC, C3D) from 144 subjects | Free for research and in commercial products; the data itself mustn't be resold, even converted | Library seed: walks, runs, jumps, fights, gestures. Raw: clips need trimming and looping. |
| Mixamo (Adobe) | Thousands of clips, FBX, on any uploaded rig | Free; fine in games; the raw files mustn't be redistributed | The personal library (`redistributable: false`). |
| Rokoko free pack | 16 walk and run cycles, with fingers | Cleared for personal and commercial use | Library seed. |
| Meshy animation library | About 700 presets (ids 0–696) through the API, with a JSON catalogue | Meshy's output terms | Rig a mannequin once ($0.20 on fal; 5 credits direct), then each clip is $0.12–0.14 on fal (3 credits direct), up to 10 per call; the bone tracks of the animated GLB are imported. Meshy also has text to motion. |
| HY-Motion 1.0 (Tencent, Dec 2025) | Open text → motion model, SMPL-H output, 200+ motion categories | Open weights; check its licence for commercial use | Self-hosted only (about 24 GB VRAM), so a later, optional sidecar. |
| SFU, Bandai Namco research sets | Mocap | Research or non-commercial only | Not used. |

**Image → 3D providers** (checked 15 Nov 2026):

- **On fal.ai:** TRELLIS.2 (Microsoft, MIT weights, PBR textures), about $0.30 a model. Hunyuan3D v2, $0.16. SAM 3D Objects, $0.02 a call, returning a GLB, a Gaussian splat and, per object, a rotation (quaternion), translation, scale and the camera pose. Tripo P2, about $1.10. Meshy's rigging, $0.20, plus $0.12 a clip.
- **Directly:** Meshy has image to 3D, rigging with a choice of skeleton templates (Mixamo, Unity Humanoid, Unreal's mannequin and others; the model must be textured and face +Z) and its animation library. Tripo rigs bipeds, quadrupeds, hexapods, octopods, birds, serpents and aquatic creatures, with 100+ presets. Ludo (built): `prop` 4 credits, `hero` 15, rigging 1.
- **fal is the one new adapter worth adding.** One key and one queue API cover TRELLIS.2, Hunyuan3D, SAM 3D, Tripo, Meshy's rigging and the angle LoRAs, so separate Meshy and Tripo adapters can wait until something only their own APIs do is needed.

**`@basementuniverse/camera-3d`** (read 15 Nov 2026). Its parameters (position, target, up, `fov`, `mode` perspective or orthographic) are the right shape for `style.view`, so a game that draws with it and Atelier could share one camera. Its maths needs fixing before anything depends on it:

- `project()` divides by the clip-space z instead of w. `@basementuniverse/vec` matrices are row-major and `mulv` is M·v, so the perspective matrix as written is the transpose of the usual one. Perspective depth comes out about one world unit off, and the orthographic projection, which should divide by w = 1, is distorted by depth.
- The orthographic box scales its height by the aspect ratio as well as its width.
- `screenToWorld` mirrors x relative to `project()`.

Atelier keeps its own projection in `core/view.ts`, tested against three.js, with a test that `camera-3d` agrees with it once fixed.

### Phase 7: 3D models and views

**Steps:**

1. **Spike, by hand, before building** (about half a day, a few dollars). Write down what's found under this phase, as the provider runs were in §9.
   - The baler (painted, three-quarter view): models from TRELLIS.2, Hunyuan3D and SAM 3D on fal, and Ludo's `prop`. How each handles the back it can't see, and whether SAM 3D's camera pose matches the art.
   - Render each at the Recycling Centre's camera (front-on, higher) with three.js. Redraw the best render in the game's style with Qwen-Image-Edit-2511 (the render and the original as inputs, with and without a depth map) and with OpenAI's edit model. Compare both with the 2D-only angle LoRA.
   - A car: one image → model → 32 directions at the game's view, rendered directly, pixelated, and redrawn (one direction per call, then 4 or 8 per image).
   - Decide from this which output route is the default for each `render`.
2. **The view.** `style.view` (§6.8), the `compass-16` and `yaw-32` presets, `yawOf(direction)`, and `core/view.ts`: pure orthographic and perspective projection, tested against three.js's matrices. §6.6's projection becomes a call into it. At the same pitch, existing motions must retarget to the same pixels: a regression test on the Phase 3 gate's frames.
3. **One renderer.**
   - `web/three/render.js` (three.js from `node_modules` through the import map) renders a GLB at a view and yaw into passes: colour (unlit albedo, and lit by the style guide's light), depth (light = near, as `depth/`), normals (green up, as `normals.ts`), mask and part ids.
   - The web app uses it directly. Tools use it through `core/render.ts`, which drives the same page in headless Chromium (Playwright, an optional dependency like `verify-preview`), kept warm between calls. Without Playwright, render tools say so and point to the web app.
   - Same file and view, same pixels: tested by hash.
   - Considered: `headless-gl` is a native build, against the stack's no-native-build rule (§4). Blender as a sidecar gives the best renders but is a large install; worth adding later for quality.
4. **Models.** An `imageTo3d` capability, on Ludo (`/assets/3d-model`, built) and a new **fal adapter** (`providers/fal.ts`: the queue API, `FAL_KEY`) for TRELLIS.2, Hunyuan3D and SAM 3D Objects, with fakes and fixtures like every provider (§13).
   - `generate_model` sends the larger original behind a canvas still (`largestSource`), background removed, and a back view when there is one (Phase 4: `back_image` stopped Ludo inventing a backpack).
   - It writes `models/<genId>.glb` and `asset.model`, through `runOp` as every paid call does.
   - The `proxy` record becomes a model.
5. **Fitting.** `model_fit_view` renders the model on a grid of yaw and pitch and scores each render against the source by silhouette IoU plus a coarse colour term (as `measureYaw` does). It refines around the best with scale and offset, and writes `model.fit`. It's seeded by SAM 3D's pose when SAM 3D made the model, and is free after the model. With pitch fitted on a few of a game's assets, `style_guide_derive` can propose `view.pitch`: the Recycling Centre's camera, measured rather than described.
6. **The Model page** (§11), opened from the Asset page or by `human_model`. Its **box editor** builds a model from boxes, cylinders and spheres placed over the fitted view, for hard-surface props where simple, exact geometry beats a generated mesh. The source is projected onto them as their texture. Faces the camera never saw are marked, so a redraw knows to invent them. Saved as `model.primitives` and rebuilt as a GLB.
7. **Renders into frames:** `generate_rotation { method: 'model', output }`, writing to `raw/<animation>/<dir>`.
   - **`direct`:** the colour pass for each direction, all fitted with **one scale and the model's ground point as the pivot**, so size and footing agree exactly. Free.
   - **`pixel`:** `direct`, then the asset's `pixelate` recipe and the palette (§7). PixelLab's `/image-to-pixelart` (unused so far, §9.1) is worth trying here too.
   - **`redraw`:** each render, or its depth or edge pass, plus the source as the style reference, through an edit model (Qwen-Image-Edit-2511 on Replicate, OpenAI, or Ludo's edit with a reference). The prompt asks for the first image repainted in the second's style, keeping its outline. `perImage` (default 1) puts several directions in one image, if the spike shows that helps. QA compares each redraw's silhouette with its render (below IoU 0.9 warns, naming the frames) and its colours with the source.
8. **Normals and light.** `normal_map { method: 'model' }` uses the normal pass at each direction's view: exact for `direct` frames, and laid on redrawn ones once their silhouettes are checked. A lit preview on the Model page turns the light round the model (the Phase 4 idea of a light that follows the mouse).
9. **Export** needs nothing new: 32 directions are 32 direction names to `sprite`.

**Gate:**
- The baler, re-angled to the Recycling Centre's camera, is accepted next to the original and passes `qa_report`.
- One car image → 32 directions at the game's view, rendered, and redrawn if the spike says that works. Every direction's silhouette is within IoU 0.9 of the model's own projection. It's exported and driven round the game.

**Built (16 Nov 2026).** Steps 2–9 as listed in §10 and §11, with what Phases 8–9 also need done first. Choices and differences from the plan:

- **Shared core first.** `style.view` and yaws (step 2), the renderer (step 3), GLB reading and writing, the fal adapter and `asset.model` (step 4) are what Phases 8–9 build on: motions project through `core/view.ts`, mannequin videos and rigged characters render through `web/render/raster.js`, glTF/VRMA importers start from `gltf.js`'s `parseGlb` and `readAccessor`, and SAM 3D Body, Meshy and Tripo are `FalClient.run(endpoint, input)` calls. Motions, bodies, skins and animations themselves aren't built.
- **The renderer is a software rasteriser, not three.js in headless Chromium** (§2 "Renderer", §14). It renders `colour` (unlit albedo × vertex colour × texture, bilinear), `lit` (Lambert with ambient, light in camera space from the style guide's word), `depth`, `normals`, `mask` and `parts` (a colour per mesh or `extras.part`) with deferred shading, a top-left fill rule, perspective-correct interpolation, `MASK` alpha, and n × n supersampling. Its matrices are tested against three.js's. Draco and meshopt GLBs are refused with a clear message (neither Ludo's nor trimesh's use them).
- **§6.6 projection is now a call into `core/view.ts`**, and Phase 3's joints for the walk template in 8 directions at 3 pitches are a fixture (`test/fixtures/phase3-joints.json`, from git 9238384): the same joints to 1e-5 px.
- **Ground point on the pivot.** A model's footprint centre is its ground point, and at a pitch the near side of a deep object projects below it. So model-rendered assets need room under the pivot (a car's pivot about two-thirds down its canvas); the tool warns when a render is cut off.
- **Not done:** step 1's spike (paid, by hand), so the defaults per `render` (`pixel` → `pixel`, `painted` → `redraw`, `prerendered-3d` → `direct`) follow the feasibility study rather than a comparison; `perImage` (several directions per redraw); Qwen-Image-Edit on Replicate for redraws (the edit route is OpenAI, Ludo or PixelLab); PixelLab's `/image-to-pixelart` for `pixel`; seeding the fit from SAM 3D's pose (it's kept on `model.pose`); and on-canvas handles for scale and ground on the Model page.
- **fal is untested live.** Endpoints and schemas are from fal's docs (16 Nov 2026, §9.5); prices are the study's list prices.

### Phase 8: 3D motions

Steps 1–6 need only Phase 7's view (step 2), not its renderer, so they can start first if wanted.

**Steps:**

1. **Format and library** (§6.8): the zod schema, the library directory, lookup (project, then library), copying on first use with `source`, and `motion_list` / `motion_get`.
2. **Importers** (`motion_import`):
   - BVH: a small parser, any channel order.
   - glTF, GLB and VRMA: the GLB's JSON and binary chunks read directly.
   - FBX: three.js's `FBXLoader` in the renderer page, since there's no good FBX parser for Node.
   - SMPL-H: HY-Motion's output.
   - Each goes through a bone map (Mixamo, CMU, Meshy's `meshyrig`, Tripo, SMPL-H, Unreal's mannequin) into normalised VRM rotations, the way three-vrm retargets Mixamo clips. On the way in: in-place, contacts detected, and the loop seam measured.
3. **Editing** (`motion_edit`, free): trim, loop (cross-fade the seam), mirror (swap left and right), speed and resample, in place, rename and tag.
4. **Meshy's library as a source** (`motion_import { meshy: <action_id> }`). A stock mannequin is rigged once and its rig task kept. Each clip after that is one paid animation call, whose GLB is imported. The catalogue is free to list, for a picker.
5. **A body per character** (`body_estimate`, §6.8): from the 2D rest poses Phase 3 already has, or `method: 'sam3d'`, SAM 3D Body on the character's still (fal: 70 keypoints in 3D, about $0.02).
6. **Projection.** For each frame:
   - Forward kinematics on the body with the motion's rotations; the ground lock generalised from §6.6 (each foot against its own rest height, in 3D); root translation in hip heights; then `core/view.ts` at the direction's yaw.
   - The output is what Phase 3 consumes: PixelLab's 18 keypoints, with `z_index` from projected depth, and eyes, ears and nose placed from the head's 3D orientation instead of guessed. They're retargeted as *rest joint + projected move*, so the character keeps its own drawn rest pose.
   - So `animate_from_skeleton`, `skeleton_render_guides`, skeleton QA and `export_cutout` take a 3D motion as well as a skeleton motion.
   - A 2D skeleton motion becomes a 3D one (side-view angles are rotations about the body's left–right axis), so there's one path.
   - PixelLab's `direction` takes 8 values. For 16 or 32 directions the nearest is sent, and the keypoints carry the true angle (to test).
7. **Cut-outs from 3D motions.** `export_cutout` already bakes each direction (§7). From a 3D motion, a limb swinging at the camera shortens, and near and far limbs swap depth mid-swing, so depth order becomes per frame: a draw-order track on each part.
8. **The painted route:** `animate_transfer_motion { motion }`. The motion plays on a mannequin with the character's body, rendered at the direction's view as a short video (WebCodecs in the renderer page, no ffmpeg) and sent as Ludo's `video`. Which formats, lengths and sizes Ludo takes is the first thing to check.
9. **The Motions page** (§11).

**Built (17 Nov 2026).** Every step, with these choices:

- **One retargeter for every format** (§2 "3D motions"). Importers read into a `SourceClip` (rest pose; local rotations and translations per frame); `retarget()` maps bones by name (VRM/Unity, Mixamo and Rokoko, CMU, Unreal, SMPL, then keywords; `boneMap` overrides), turns the rig into VRM's frame from its hips-to-head and right-to-left-hip directions, and aligns each bone by where it points at rest (its hips and chest by two directions). The ground is the motion's own lowest ankle, so a BVH whose root offset is 0 but whose frames hold its height comes out right. Checked by hand on Unity's humanoid FBX samples (a circling walk, a sprint and jump down, a victory dance) and by tests on BVH in a T-pose, an A-pose, facing away and z-up, a VRMA, and SMPL with a z-up root.
- **FBX in Node, not in a page.** three.js's FBXLoader runs in Node once texture loading is stubbed; tracks with no keys (seen on a Unity toe) are skipped.
- **SMPL** has no template file here: its skeleton is the typical body at 0.93 m to the hips, which is enough since its rest is a T-pose with world-aligned joints (its local rotations are already VRM's). `up: 'auto'` stands AMASS's z-up captures up.
- **Phase 3's motions convert** (`motion_import { fromSkeleton }`, `motionFrom2D`): a side-view angle is a turn about x from where the bone points at rest, arms hanging as `STAND`. The 3D path reproduces Phase 3's joints to 0.42 px (walk), 2 px (run) and 0.02 px (idle) in 4 directions at 2 pitches (test/motions.test.ts). Skeleton motions still take the 2D path, so nothing that passed the Phase 3 gate changed.
- **Projection** (`motion3d.ts`): the body's 18 keypoints in 3D (eyes, ears and nose from the head's own orientation), the hips held so a planted foot (by the motion's contacts) stays at its standing height, in the air rising with the motion from the nearest planted frame; then `viewRotation(pitch, yaw)`. `z` is the depth in quarters of the shoulders' width, 0 nearest, as PixelLab's `z_index`.
- **Cut-outs** get a `<bone>.depth` track per part from 3D motions only; `CutoutSprite` sorts by it when present, so earlier exports draw as before.
- **The mannequin video** is rendered by the shared renderer and encoded by ffmpeg when it's installed (H.264 MP4), else as an animated GIF on white, and sent to Ludo as a data URL (taken live, 22 Nov 2026: §9.2). Originally whether Ludo accepted a data URL, or these formats, is untested (§14): the tool says so, and `video` still takes a hosted URL.
- **Meshy's library** goes through fal's multi-animation endpoint on a mannequin GLB Atelier writes (a T-pose of boxes, 1.7 m), with `skeleton_template: 'mixamo'` so the clips' bones are known; calls live on a `mannequin` asset of kind `reference`. Whether Meshy rigs a box mannequin is untested.
- **Not done:** writing VRMA; the free Meshy catalogue as a picker; orbiting the mannequin on the Motions page; per-frame redraws are Phase 9's.

**Gate:** `hero` and the goblin (the Phase 3 pair) each get a library walk and a slash across the body, which §6.6's side-view motions can't express, in 8 directions. PixelLab draws them, and both pass `qa_report` with skeleton following. A painted character gets the slash in 3 directions through Ludo. A cut-out of the slash plays in the game.

### Phase 9: animated 3D characters

The two halves together: a character's own model, rigged, playing library motions, rendered per direction.

**Steps:**

1. **Rigging** (`rig_model`): Meshy (bipeds; the skeleton template chosen to match a bone map), Tripo (its rig check first, then biped, quadruped, bird and other types), or Ludo (1 credit). The rig's bones are mapped to VRM humanoid bones on `model.rig`, and the character's body (§6.8) then comes from the model rather than from 2D poses.
2. **Motions played locally.** Library motions are retargeted onto the rigged model in the renderer (three.js's `AnimationMixer`), so after the rig a motion costs nothing per clip, unlike provider presets.
3. **Frames per direction:** `animate_from_model { motion, directions, output }`.
   - **`direct` and `pixel`:** rendered frames with one scale for every direction, and a normal map per frame. Contacts, fps and loop come from the motion.
   - **`video`:** the character's own render as Ludo's transfer-motion video, onto its painted still. A better guide than Phase 8's mannequin.
   - **`keypoints`:** the rigged model's projected joints to PixelLab, as in Phase 8.
   - Per-frame redraws aren't offered: frame-by-frame edits flicker, while the other routes keep each frame tied to its neighbours.
4. **Quadrupeds and other bodies:** Tripo's rig types with bone maps of their own, motions from Tripo's or Meshy's presets where they fit. This is Phase 3's quadruped skeleton idea, done in 3D.

**Built (17 Nov 2026).** Steps 1–4, with these choices:

- **Ludo rigs, not Tripo.** Ludo's API (checked 17 Nov 2026) rigs any GLB (`rigModel`, 1 credit: `rig_type` general for any body, humanoid_template's 22 named joints, or more), names joints the Mixamo way on request, and retargets its presets (`animate3DModelPreset`) or makes prompted motions (`animate3DModel`) for any rig, including animals: everything step 4 wanted from Tripo, on a provider already built. Meshy through fal is the other humanoid rigger. A Tripo adapter can follow if Ludo's rigs fall short.
- **Skinning in the shared renderer** (`skin.js`), not `AnimationMixer`: a rigged GLB's nodes, skin and joint weights are read as they are (no baking), and each pose is linear blend skinning before the rasteriser, the same in Node and on the Model page.
- **Motions on the rig** run the importers' rest alignment (`restAlignment`, split out of `retarget()`) backwards: a VRM bone's world turn from rest becomes the rig joint's, in the rig's own frame; unmapped joints (extra spine bones, fingers) follow their parents at rest. Holding the feet to the ground follows motion3d.ts exactly. A test plays the converted walk on a rigged mannequin and finds every joint where Phase 8's forward kinematics on the same body puts it, to 1e-5.
- **Clips** (animation-only GLBs from Ludo) are sampled like any glTF animation and applied to the rig's nodes by name (exact, else without a rig prefix).
- **One scale:** the original model's scale (its fit, or what its frames used), carried over by the rigged model's height against the original's, since a rigger may resize it. The ground offset is the rest pose's, so a jump leaves the ground.
- **Per-frame normals:** `normal_map { method: 'model' }` renders the rig in each frame's pose for animations from `animate_from_model`.
- **Not done:** Ludo's `create3DModel { rig: true }` (rigging while generating); Tripo; a pick between a prompted clip's candidates beyond naming them apart; the free Meshy catalogue.
- **Untested live:** Meshy's rigs, and Ludo's clips. Ludo's humanoid template rig with Mixamo naming was run live (22 Nov 2026) and maps cleanly; its mesh came back facing +Z whatever the model's front, which is why a rig has its own front now (§6.8).

**Gate:** A `prerendered-3d` (or pixelated) character with walk, run and an attack in 8 directions, normals included, rendered from its rigged model, plays in the game. A quadruped walks in 4 directions.

### Ideas noticed while scoping 7–9

- **Video → motion.** Motion capture from a phone video, or from a generated video, with a pose-tracking model such as GVHMR (used to build HY-Motion's data) or SAM 3D Body over each frame. It would make the library open-ended.
- **Attachment points from the model.** A sword on the hand bone, rendered as its own layer per frame: the Phase 4 idea, exact now.
- **Shadows from the model.** A real cast shadow under the style guide's light instead of an ellipse.
- **Scenes in 3D.** SAM 3D lays out several objects from one image with their poses, so a mockup could become a 3D blockout, with each prop rendered at the game's camera.
- **Tiles from models.** A wall or cliff module rendered at the game's view into a tileset.

### Phase 10: MCP Apps (interactive widgets)

**What they are** (checked 14 Nov 2026, §15):

- MCP Apps is an official MCP extension (`io.modelcontextprotocol/ui`, stable spec 2026-01-26).
- A tool names a `ui://` resource in `_meta.ui.resourceUri`. The resource is one HTML document (`text/html;profile=mcp-app`), which the host renders in a sandboxed iframe and hands the tool's input and result.
- Over postMessage, the view can call the server's tools (the host proxies the call), update the model's context, send a message as the user, open a link, and ask for another display mode.
- Tools with `_meta.ui.visibility: ["app"]` are hidden from the model and callable only by views.
- The CSP blocks everything by default. `_meta.ui.csp` lists the domains a view may load from.
- The SDK is `@modelcontextprotocol/ext-apps`: `registerAppTool` and `registerAppResource` on the server, and the `App` class in the view.
- **Hosts:** Claude on the web and Claude Desktop render them. Claude Desktop runs local stdio servers from `claude_desktop_config.json`, and that is how the official examples are connected. Claude reports `inline` in the conversation, and `fullscreen` in the side panel or full screen. Claude Code returns the text result only.

**Where Atelier is used decides the priority.** If most Atelier work happens in a surface that doesn't render widgets, the web app and the queue stay the main way in. That's why Phase 5 comes first. Step 1 checks the surfaces actually in use.

**Design:**

- **Widgets are for short interactions in the conversation.** Deep editing stays in the web app, or later a widget in the side panel (fullscreen), reusing the Phase 6 components.
- **Data, not URLs.** The iframe runs on a Claude sandbox origin behind a deny-by-default CSP. Loading frames from `http://127.0.0.1:<port>` would need CSP entries and depends on the browser's rules for private-network requests. So widgets get frames as data URLs: in `structuredContent` for small sets, and through `ui_frames` in chunks for large ones. "Open in the web app" stays available as a link.
- **Build.** The web client has no build step, but a `ui://` resource must be one self-contained document. Two options:
  - (a) Put it together when serving: the server inlines preact, htm and the widget module.
  - (b) A build step for widgets only, with esbuild (already installed through vite).

  Try (a) in the step 1 spike, and fall back to (b). Either way, move the viewer, gallery and review controls into modules that `web/app.js` and the widgets both import.
- **Fallback.** Tools keep their content blocks, and add `structuredContent` for the view. The server checks whether the client declared the extension. A `human_pick` in a host with widgets returns the picker and needs no browser. Anywhere else, it returns the URL as today.
- **Human steps without `job_wait`.** With a widget, Claude ends its turn after the tool ("pick one above"). Your click calls `ui_request_submit`, which runs the same code as the web app's submit. It then puts the result in the model's context and sends a short message ("Picked #3") so Claude carries on. Nothing blocks, and there's no browser hop.
- **Old widgets.** A widget from earlier in the conversation can show stale state, such as candidates already picked. Each one checks `ui_state` when it loads and disables itself if what it shows has been superseded.
- **Caching.** Claude Desktop is reported to cache `ui://` resources until it restarts. Put a content hash in the resource URI (`ui://atelier/viewer-<hash>.html`) so every build is fetched fresh.

**Steps:**

1. **Spike** (about an hour). One viewer widget on `contact_sheet`, in each surface Atelier is used from. Check whether it renders, the build option, data-URL images under the default CSP, and the size limits. Write down what was found under this phase, as the live runs were for providers in §9.
2. **Frame viewer, read-only.** On `contact_sheet`, `normalise_frames`, `preview_gif` and `qa_report`: playback per animation and direction, zoom, pivot and baseline overlays, and QA flags on the frames they concern.
3. **Candidate picker.** On `generate_variations` and `human_pick`. Also on `extract_objects { dryRun }`, to choose which objects to keep (the "layer picker" idea from Phase 2).
4. **Review card.** On `human_review`: play, then Approve, Request changes or Reject with notes. Geometry edits stay in the web app, behind a link.
5. **Queue plan.** On `task_list` at the start of a run: the batch with its estimates and checkboxes, and a budget field. **Run selected** sends the selection. This is where Phase 5 and Phase 10 meet.
6. **Spend meters** on `usage_report` and `usage_balance`. An **export preview** on `export_asset`: the real `@basementuniverse` packages, inlined into the resource rather than loaded from unpkg, play the sprite. This is also the Phase 1 leftover Atlas preview, shared with the web app.
7. **Later, only if 2–5 work well:** the mask painter, skeleton editor and annotation tools as side-panel widgets.

**Gate:** In Claude Desktop, generate variations, pick one inline, review inline and preview the export inline, with no browser. The same flow still works in a host without widgets (Claude Code), through URLs and text.

**Development:** MCP Inspector shows resources but doesn't fully render apps. The ext-apps repo's `basic-host` does. The ext-apps skills plugin helps in Claude Code (`/plugin marketplace add modelcontextprotocol/ext-apps`, then install `mcp-apps`). Atelier's own `/widgets` page (below) is the quickest check.

**Built (17 Nov 2026).** Steps 1–6; step 7 (painting and posing as side-panel widgets) is left for after the gate. Choices and findings:

- **Step 1, as far as it could go here.** This session runs in Claude Desktop's Code tab, which didn't show widgets, so the spike ran against a host of Atelier's own: `/widgets` on the web app, a minimal MCP Apps host (the `ui/initialize` handshake, tool input and result notifications, `tools/call` proxied to an in-process MCP client that declares the extension, `ui/message`, `ui/update-model-context`, `ui/open-link`, size changes), with the widget in an iframe sandboxed as a real host sandboxes it (`allow-scripts`, no same origin). Every view, inline scripts, data-URL images and the export preview's packages injected as inline scripts worked there. Whether Claude Desktop's chat renders them, and what its CSP allows, is the first thing for the QA round; the Code tab is expected to show text only.
- **The build is option (a):** linked when served. `src/mcp/bundle.ts` turns each module's top-of-file imports into consts read from the modules already linked, and its exports into a returned object; it handles the shapes preact's, htm's and ext-apps' published ESM builds use (`export { a as b }` at the end, `export default`) and refuses anything else. The document is about 390 KB, 340 KB of it the ext-apps SDK (with zod). Its URI carries a hash of the content, fixed for the process; editing `web/ui` while the server runs rebuilds the document under the same URI (development).
- **ext-apps 1.7.5, not 2.x:** 2.x is built on the MCP SDK 2 packages (`@modelcontextprotocol/server`); Atelier is on SDK 1.x.
- **Sizing:** the SDK's `autoResize` measures in `requestAnimationFrame`, which didn't run in a sandboxed frame whose pane was hidden, leaving widgets at their first height; the widget reports its own height from a ResizeObserver and a MutationObserver instead, a pixel over (a fractional height otherwise tips the frame into a scrollbar), never from `documentElement.scrollHeight` (it can't be less than the frame, so the spare pixel fed back). Nothing in the widget is sized in `vh`: in a frame that grows to its content, vh follows the frame, and a `max-height: 70vh` stage never grew.
- **A tool result can arrive before Preact runs its effects,** so the latest result is kept outside the component tree and handed to it when it mounts. Seen live in the preview host: the first widgets stayed on "Waiting for Atelier…".
- **Data, not URLs,** as designed: frames come through `ui_frames` in chunks of about 2.5 MB; `structuredContent` carries no images, since a host may put it in the model's context.
- **The export preview** runs the same packages as the HTML preview: their UMD code is read from the game's `node_modules`, then `$ATELIER_GAME_COMPONENTS`, and injected as inline scripts; failing both, unpkg URLs, which the resource's CSP (`resourceDomains`) allows. Tilesets aren't played: their preview needs `tile-map`, and the widget says to open the HTML one. Cut-outs play in the HTML preview only.
- **Picks and reviews from a widget** mark the request watched before submitting, so Request changes reaches Claude (in the conversation) rather than becoming a queued task. Requests made under a task claim keep the URL path, since a queue run never waits.
- **The queue plan** reorders the queue (the chosen tasks first) and sends the run's words; the run's budget starts when Claude calls `task_list { budgetUsd }`, as before.
- **The web app shares the components:** the Gallery uses `CandidateGrid`, the Dashboard's balances `BalanceList`, and the new Export preview page `ExportPlayer`. The full asset viewer stays in `app.js`: it carries the markup tools, which widgets don't have yet.
- **Seen live (21 Nov 2026): the Code tab renders widgets, but sometimes refuses their calls.** In a Claude Desktop Code session, a few frame viewers showed `MCP error -32603: IPC not available for MCP tool call` while the rest worked. That error is Desktop's, not Atelier's: its renderer gives each widget frame a bridge for `tools/call`, and for a Code session the bridge only carries a tool-call route when the session is ready to take widget calls at the moment the frame mounts. A frame that mounts before then keeps a bridge without one, so every call from it fails and retrying doesn't help. The call never reaches Atelier, so nothing is lost. The widget now treats any JSON-RPC error from `callServerTool` as the host being unreachable: a load that fails shows a note and the tool result's own pictures (the contact sheet or GIF the model saw) instead of the error, and a failed pick, review or run says to use the web app or tell Claude. The preview host has a checkbox that refuses calls the same way.
- **Not done:** step 7; showing a `look` or `annotate` request as a widget; a display-mode (fullscreen) button. (All three built in Phase 20.)

---

### QA round: characters (22 Nov 2026)

Remaking the Recycling Centre's walking and carrying people (chibi bodies in 8 directions; heads drawn over them at runtime, so the head must be the same size in every frame; 16 walk frames per stride, picked by distance) turned up the bugs and gaps below, written up in `.local/qa-tasks-20261122.md`. All are built and offline-tested (504 tests); what needs a live run is marked.

- **The rig's own front** (§6.8 `rig.front`): measured from the skeleton at `rig_model` time, or the first time an older rig is rendered; the Model page's Rig card and `asset_update` set it by hand. Every rig render (sheets, `render_model { motion }`, `animate_from_model`, guide videos, normals) uses it.
- **Ludo's duration** (§9.2): `animate_transfer_motion` sends the guide video's own length, warns when the frames won't hold a whole number of cycles, and `animate_from_model { output: 'video' }` passes `prompt`, `fromAnimation`, `duration`, `model` and `frames` through.
- **Motions** (§6.8 "Measuring a motion"): seams in typical steps with the hips counted on their own; `motion_get` and `motion_list` report the cycle, drift and a duplicated end frame (which `loopSpan` drops from timing); `motion_edit` gains `cycle` (one whole cycle, its seam and drift spread linearly across it: each bone turned back by `slerp(I, (q[a+P] q[a]⁻¹)⁻¹, k/P)`, the hips by `(T[a+P] − T[a]) k/P`), `frames`, `duration`, `neutralise` (`q · slerp(I, mean⁻¹, 1 − keep)`) and `notes`; `loop` warns when the clip isn't about one cycle. The QA round's `loopfix.py` and `chibi.py`, built in.
- **Seam gate:** `animate_from_model` (paid outputs), `animate_transfer_motion { motion }` and `animate_from_skeleton { motion }` refuse a loop whose seam jumps more than 1.5 steps before anything is sent, unless `acceptSeam`.
- **A typical body for a chibi:** `animate_transfer_motion { motion }` uses the character's rigged model when it has one; with no rest poses, body or rig, a still whose top 12% is wider than 16% of its height (an adult's is about 8%) is refused unless `confirmTypicalBody`.
- **Masked edits** (§7 "Edits"): put back on their frame; a redrawn figure is kept as a candidate instead. `candidate_select` of an edit's candidate replaces only its frame (it used to replace the whole direction).
- **Proportions and hands** (§7): `qa_walk_cycle` and `qa_report` measure each direction's head against its stand; `qa_report` checks forward hands; `animate_transfer_motion` and `animate_from_model { output: 'video' }` take `qa: { minHeadRatio, retries }` to redraw small heads within the budget, keeping the closer drawing. Measured on raw frames, which the import fits to the still's height.
- **Models** (§6.8, §9.5): `seed`, Hunyuan3D's input flattened, multi-view models and `views: 'auto'` (untested live), the flat-model warning, `colour.gamma`, `modelHistory` with `asset_revert` for model and rig generations, `model_texture_edit`, `model_share`, and stills from the rig (`animate_from_model { frames: 1, at }`, `generate_rotation { method: 'model', model: { rig | motion, at } }`, which with `output: 'redraw'` makes a painted still in a motion's pose to start a transfer from). `render_model`'s mask pass is white on black.
- **Smaller results:** `asset_update` returns the changed paths (`full` adds the record); `project_status` counts assets by kind past 25 (`compact`); animating, normalising and QA tools return a sheet of the directions they touched (`sheet: touched | all | none`); `normalise_frames { directions }`; `motion_get` and `motion_edit { sheet: false }`; the "untested" warnings on guide videos are gone.
- **Not done:** painting the texture area to recolour on the Model page, or redrawing it from the still; warping a still's arms along the rig's bones (cut-out style) into a motion's pose; template-matching the stand's head for its scale and place (the game's `people.py` does); telling a cross-faded loop that skips part of a stride (seen on `cw-a`, 1.4 steps) from a clean one.

### The plan after Phase 10 (review, 24 Nov 2026)

A review of Atelier against the Recycling Centre on 24 Nov 2026 (the Assets, Asset and Model pages, the 22 Nov QA notes, and the game's own art scripts) found that the capabilities are ahead of the workflow:

- **There is no workflow layer.** There are 93 tools, and the web app shows and reviews but can't make anything. Every paid step starts as words to Claude, and each session works out the pipeline again. The proven pipelines live in `.local/qa-tasks-20261122.md` and in the game repo.
- **The game does two of Atelier's jobs itself.** `recycling-centre/web/tools/art/people.py` composites head parts onto the bodies, finding the head in every frame by template matching. `recycling-centre/web/tools/art/render_glb.py` renders the vehicles in 32 headings in Blender at the game's camera (orthographic, pitched 55°, with a shadow pass).
- **One camera number serves two cameras.** The Recycling Centre's `style.view.pitch` is 1°, fitted to the chibi characters, which are drawn nearly level. Its vehicles are drawn and rendered at 55°. Every model render, ring thumbnail and fit for a prop or vehicle uses 1°.
- **Stills are trusted to face the direction they're named.** The car's `raw/stand/s` shows its front and left side (headlights at x 75, tail lights at x 236 on a 256 px canvas): it was drawn turned roughly 45–60° towards `w`, from well above. `stand/n` is the same from behind. All three stills span x 14–243, each fitted to the canvas on its own, so their scales disagree. The front was set by hand, so `model_fit_view` searched only ±30° round `s` and reached 6.8% overlap. The direction ring itself is right: the rendered `e` faces right and `w` left.
- **Characters fail on the head.** In round 2 of the 22 Nov QA round, 4 of the 10 final carry-walk directions were first tries. The rest were retries or hand redraws for head size, seams or hands.

So the plan is: Phase 11, the quick fixes; then four phases in order (12–15), each standing on the one before; then a backlog (16–21) of every idea noted while building Phases 1–10 that isn't built yet. The backlog has no fixed order: each phase is small enough to pick up between the main ones. The gates of Phases 5–10 still need their live runs; the gates below exercise most of them along the way.

### Phase 11: quick fixes (planned and built 24 Nov 2026)

Round 2 of the 22 Nov QA round (`.local/qa-tasks-20261122.md`, "Phase 7: new findings") was written after round 1's fixes were built, and none of it was in the code yet. With the camera and fit problems the review found, these cost credits or make wrong art while they stay open.

**Steps:**

1. **Ludo durations per model (QA 7.1).** `ludoDuration()` (`src/core/ops.ts`, line 247) assumes half seconds from 1 to 5 for every model. Hydra takes only 3–5 (seen live: HTTP 400, `Invalid duration 2 for model 'hydra'. Valid durations: 3, 3.5, 4, 4.5, 5`), and the video path of `animate_from_model` uses hydra.
   - A table of valid durations per model in `src/providers/ludo.ts` (`forge` and `forge-pixel` 1–5, `hydra` 3–5, in 0.5 s steps), checked in `animateTransferMotion` before anything is sent. The cycle-count warning (`ops.ts` lines 339–346) uses the same table.
   - `fitDuration: true` on `animate_transfer_motion` and `animate_from_model`: the guide video is played slowed to the nearest valid length, as an in-memory retime in `performanceFrames` (`src/core/rigmodel.ts`), never saved as a motion.
   - Refused before sending, the error names both fixes: `motion_edit { duration }` or `fitDuration`.
2. **Retries that change something (QA 7.2).** `redrawSmallHeads` (`ops.ts`) repeats the same prompt and still, and back views got worse (staff nw 0.77 → 0.71, n 0.77 → 0.67). A retry now adds a proportion clause ("keep exactly the same head size and body proportions as the still, the whole time"), and for directions facing away (yaw beyond ±112.5°) "keep the same facing, seen from behind". It changes the seed where the provider takes one, and the warning says what changed. By hand, the clause gave nw 0.89 and n 0.87.
3. **The seam in the same retry (QA 7.3).** `qa: { maxSeam }` (default 1.75 × the median step), measured on the imported raw frames as `qa_walk_cycle` measures it (`src/core/qa.ts`), so a direction with a loop jump is redrawn in the same call and shares `retries`. The `qa` option is in `TransferMotionOptions` (`ops.ts` line 244) and `ModelAnimateOptions` (`rigmodel.ts` line 770), and in both tools' schemas in `src/mcp/server.ts`.
4. **Contacts from the motion (QA 7.4, 7.5).** The video path of `animateFromModel` (`rigmodel.ts`, `if (output === 'video')`, line 837) returns before contacts are set; the direct path sets them (line 895). Set them from `perf.contacts(frames)` for the frames Ludo returned. In `qa_walk_cycle`, an animation whose `action` is `model:motion:<id>` takes its contacts from the motion, instead of one direction's suggestion recorded for all (`qa.ts` lines 212–220).
5. **Stale tool schemas (QA 7.6).** Send `notifications/tools/list_changed` after connecting, and derive `VERSION` (`server.ts` line 77) from a hash of the tool schemas, so a client sees a new version whenever a schema changes.
6. **Both hands (QA 7.7).** `qaHands` (`rigmodel.ts` line 972) checks each projected wrist on its own. In front and back views it also checks that the two are about symmetric round the body's centre line. Seen live: one hand on the tummy and the other held out sideways passed.
7. **A camera per kind of asset.** `style.view` becomes `style.views`: `{ default: View, byKind?: { <AssetKind>: Partial<View> } }`, and any asset may set `view` (a `Partial<View>`). An old `style.view` reads as `views.default`.
   - `viewOf(style)` and `pitchOf(style)` (`src/core/view.ts`) become `viewOf(style, asset?)`. Every caller passes the asset: `src/core/models.ts`, `rigmodel.ts`, `motion3d.ts`, `ops.ts`, and the Model page's `GET /api/assets/:id/model` (`src/web/server.ts`).
   - The Model page says which camera it is using and where it came from (default, kind or asset), and `model_fit_view` says when a fitted pitch is far from it, proposing which kind the asset belongs to.
   - In the Recycling Centre: `default` and `character` stay at 1°; `object`, `prop`, `scene` and `tileset` go to 55° (`render_glb.py`'s `PITCH`).
8. **The fit searches the whole turn when it has to.** `fitModelView` (`models.ts` line 448) searches only ±30° round a front set by hand. When that search's best IoU is under 0.5, it searches the whole turn too, keeps the better, and says so.
9. **The logo.**
   - `web/atelier-icon.png`: a square crop of `atelier-site/resources/logo/Atelier Icon.png` (2,000 × 1,200, the drawing at x 463–1,536, y 181–1,018), served from `STATIC_DIR` like `style.css`. It's the favicon in `web/index.html` and `web/widget-host.html`, and sits at about 24 px before the project name in the header (`App`, `web/app.js`).
   - `web/atelier-logo.png`, the full logo, on empty states (no assets, an empty queue).
   - The dark theme's background is `#161618` (`web/style.css`), and the outline is dark purple, so in dark mode the icon sits on a light rounded tile (or a light-outline variant is made).
   - `--accent` moves from blue to the logo's purple.

**Gate:** In the Recycling Centre, the car's Model page draws the car at 55° and fits its `w` still above 0.9 IoU. One body's carry-walk, redrawn from a loop under 3 s with `fitDuration` and `qa: { minHeadRatio: 0.88, maxSeam: 1.75, retries: 1 }`, passes `qa_report` with no hand redraws.

**As built (24 Nov 2026).** All nine steps, offline-tested (517 tests); the Model page, the header, the empty states and the widget preview page checked in a browser, in both themes. The gate needs the Recycling Centre, Ludo credit and a live run. Where the build differs from the steps, or adds to them:

1. **Durations.** `LUDO_DURATIONS` and `ludoTransferModel()` in `src/providers/ludo.ts`, offered through a new optional `Provider.transferDurations(req)`, so the op asks the provider rather than knowing Ludo. `transferDuration()` (`src/core/ops.ts`) picks the length: a given `duration` must be valid (refused otherwise); a preset's is moved to the nearest valid; a guide's own length is rounded to half seconds and refused when the model won't take it, naming `motion_edit { id, duration, saveAs }` and `fitDuration`. With `fitDuration`, the guide plays over the smallest valid length at or above its own (the largest, sped up, if it's longer than any), or over `duration` when one is given. The retime is `seconds` on `performanceFrames` and `mannequinFrames`: more frames over the same stretch of motion. The guide's length comes from the motion (`guideSeconds`), so nothing is rendered twice. The cycle-count warning uses the same table and suggests `fitDuration`.
2. **Retries.** `redrawSmallHeads` became `redrawFailedDirections`. Failed directions are grouped by the words they need (`retryClauses`: `PROPORTION_CLAUSE`, `FACING_AWAY_CLAUSE` for a small head beyond ±112.5°, and `SEAM_CLAUSE`, "one seamless loop: the last frame leads straight back into the first", which the steps didn't name), one request per group, the clauses appended to the call's own `prompt`. Ludo's transfer takes no seed, so only the words change, and the result says so with the prompt sent.
3. **Seams.** `measureSeam`, `seamJumps` and `qaSeams` in `src/core/qa.ts`, which `qa_walk_cycle` now uses too, so both measure alike: last → first over the median step, a jump only if it is also 1.25× every step inside the loop. Checked only for looping (`repeat`) animations. A retry is kept unless its shortfall (how far below the head threshold plus how far above `maxSeam`, each relative) is worse than the first drawing's.
4. **Contacts.** The video path sets `contacts` from `perf.contacts(n)` for the n frames that came back, or clears stale ones when the performance has none (a clip). `qa_walk_cycle` on an animation whose `action` is `model:motion:<id>` and that has no contacts records the motion's (`qa_contacts`, "from motion <id>") and judges every direction by them.
5. **Schemas.** The version is `0.2.0-tools.<10 hex>`: a SHA-256 of every registered tool's name, title, description and input schema as JSON Schema (`watchSchemas` wraps `registerTool`, so the app-only `ui_*` tools count too). `notifications/tools/list_changed` goes out on the client's `initialized` notification rather than straight after `connect`, since the protocol allows nothing but pings before it.
6. **Both hands.** Front and back views (|sin yaw| < 0.5), when the rig's two wrists are mirrored round its centre line (within 10% of its height): in a band ±6% of the figure's height round the hands, how far the drawn figure reaches each side of its centre line (the thighs' centre, as for side views), less the same for the rig's render. More than 0.08 of the height (`HANDS_ASYMMETRY_WARN`) in more than half the frames warns, with the prompt that fixed it by hand.
7. **Cameras.** As planned; `byKind` keys are validated as asset kinds (`z.partialRecord(AssetKind, ViewPatch)`). `describeViewSource` words the source for the Model page and tool results. `model_fit_view`'s camera note (`cameraNote` in `src/core/models.ts`) needs IoU ≥ 0.7 and 15° from the asset's camera, and names a kind whose camera is within 7.5° first. `style_guide_derive`'s `pitchProposal` groups fits by kind and proposes `views.byKind.<kind>.pitch`, or `views.default.pitch` when there's only one kind and no cameras by kind yet.
8. **The fit.** As planned (`WHOLE_TURN_BELOW = 0.5`). The front set by hand is kept, so a still found turned is recorded in `fit.yaw` and the warning says which of the two is probably wrong.
9. **The logo.** `web/atelier-icon.png` (256 px, the drawing padded 4% to a square) and `web/atelier-logo.png` (360 px wide) were made from the site's files with sharp. The accent is `#6b3fc6` light and `#b88cf6` dark, and the widgets' fallback accents follow. In dark mode the icon and the empty-state logo sit on a light rounded tile. Empty states: no assets on the Assets page, and an empty queue.

### Phase 12: the workflow spine (planned 24 Nov 2026, built 25 Nov 2026)

Every asset knows its stage and what to do next, and the proven pipelines are recipes: buttons in the web app, and MCP prompts (slash commands) in Claude. The web app is rebuilt round the stages a game artist works through. Phases 13–15 are mostly recipes and pages on top of this, so it comes first.

**Steps:**

1. **Split the client first.** `web/app.js` is one 192 KB file with 34 components. Move each page into `web/pages/<page>.js` and shared parts into `web/components/` (as `web/ui/` began for the widgets), with no change in behaviour, and a test that every route renders. The restructure below is then a set of small changes.
2. **Asset stages.** `src/core/stage.ts`: `assetStage(project, asset)` works the stage out from what's on disk and in the record, so nothing new needs keeping in step:
   - `concept` (a record, perhaps references) → `stills` (a stand still in the default direction) → `directions` (every drawn direction has one) → `model` (a fitted model, where the kind uses one) → `animated` (every animation on the record or in its brief has frames in every drawn direction) → `checked` (a `qa_report` since the frames last changed, no fails) → `approved` (`status`) → `exported` (`exportState`, `src/core/project.ts` line 408, not stale).
   - Stages per kind (`STAGES_BY_KIND`): tiles and tilesets skip `model` and `animated`; props skip `animated` unless they have animations; references and scenes have their own short list.
   - `qa_report` keeps its last result on the record (`asset.qa: { at, status, counts }`, `affectsExport: false`), so a stage can tell whether QA is older than the frames.
   - `asset_get`, `asset_list` and `project_status` include the stage; `GET /api/assets` too.
3. **Next steps.** `src/core/nextsteps.ts`: pure rules, `(project, asset, stage) → Suggestion[]`, each `{ id, level, text, action? }`, where an action is a recipe to run, a page to open or a prompt to copy. Served as `GET /api/next` (the project) and `GET /api/next?assetId=`, as the free tool `next_steps`, and inside `project_status`. The first rules:
   - frames changed since the last QA; QA fails, each with its issue;
   - an export older than the asset;
   - a model with no fit, or a fit under 0.85 IoU, or a fitted pitch far from the asset's camera;
   - a stand still whose drawn yaw differs from its name (once Phase 14 audits directions);
   - an animation in a brief with no frames; a direction missing from one animation but present in others;
   - a motion with a seam over 1.5 steps that an animation was drawn from;
   - pending jobs, open requests, and tasks waiting for review.
4. **Recipes.** `src/core/recipes/<id>.ts`, each `{ id, title, kinds, inputs (zod), estimate(project, args), steps(project, args), judgement }`. A step calls the same functions the tools call, so budgets, provenance and the ledger work unchanged.
   - **Run from the web app.** Free recipes run at once. A paid recipe with `judgement: false` runs on the server through `runOp` (`src/core/pipeline.ts` line 236): this is the "Run now" idea from Phase 5, and it needs a `perDayUsd` cap to be set. A recipe with `judgement: true` becomes a task (`kind: 'recipe'`, the recipe and inputs in its brief), done in the next queue run.
   - **Run from Claude.** Each recipe is also an MCP prompt, registered beside `complete-queued-tasks` (`server.ts` line 3038), so Claude Desktop and Claude Code list it as a slash command.
   - **The first recipes:** `new-prop` (variations → pick → normalise → QA → export); `new-character` (concept or references → stand → directions → review); `add-animation` (the round-2 route for a character with a rig: seam check, `animate_from_model { output: 'video' }` with the carry or pose prompt, `qa` retries, normalise, QA); `fix-loop` (`motion_get` → `motion_edit { cycle }` → redraw); `vehicle-directions` (the model route; Phase 14 added a free direction audit before rendering, and the tournament to its task); `audit-asset` (QA, mirror check, export check, the next steps); `what-next` (the next-step list for the project).
5. **A playbook.** `docs/playbook.md`: the lessons the live runs paid for, in a form Claude reads at the start of a session. Which 3D generator for which body (TRELLIS.2 flattens big heads; Ludo hero invents hair on the back; Ludo prop with a back is a card), Ludo's durations, the proportion clause, the carry prompt naming both hands, transparency in OpenAI prompts, the layer split's description. Served as the MCP resource `atelier://playbook`, pointed at from `INSTRUCTIONS` (`server.ts` line 171), and kept up to date as part of each QA round.
6. **The new structure.** Sections follow the way an art department works, with money and logs at the side. Old hash routes redirect.

   | Section | Route | Holds | Replaces |
   | --- | --- | --- | --- |
   | Home | `#/` | What needs you (reviews, blocked tasks, QA fails, stale exports), the next steps, recent work, a small spend meter | Dashboard, Inbox's "waiting for you" |
   | Direction | `#/direction` | Style guide, palette, cameras per kind (Phase 11), the reference library, kits' look (Phase 13) | Style guide, references on the Assets page |
   | Production | `#/production` | Every asset on a board by stage, filtered by kind, with its next step on the card | Assets |
   | Studios | `#/studio/…` | Character Studio (Phase 13), the Model page, Motions, the Joints page | Model, Joints and Motions as separate pages |
   | Work | `#/work` | Everything between you and Claude: queued, running, waiting for you, done; budgets; Run the queue now (Phase 15) | Inbox, Queue |
   | Ship | `#/ship` | Export state per asset, the combined export, the export preview | Export preview |
   | Settings and costs | `#/settings` | Keys, budgets, balances, the ledger, History | Dashboard's lower half, History |

7. **The Asset page in tabs** (`#/asset/<id>/<tab>`), with the frame viewer always at the top: **Overview** (stage, next steps, QA summary, status), **Directions** (stills, mirroring, candidates), **Animations** (each animation, its source motion or prompt, add animation), **Model and rig**, **Finishing** (effects and variants with on/off toggles and a preview of each: an idea from Phase 2; normal maps, collision, pixelate), **Export**, **History**. Each tab carries its recipes as buttons with an estimate ("Draw 4 variations, about $0.05"; "Render 32 directions, free").
8. **Small ideas noted while building Phases 5–7:**
   - **QA → task:** a Fix this button beside each `qa_report` issue, which queues a task scoped to the flagged frames with the issue as an annotation.
   - **Browser notifications** (the Notification API) when a task reaches `review` or `blocked`, or a recipe finishes, while the web app is open.

**Gate:** In the Recycling Centre, the Production board puts every asset at a stage that ten spot checks agree with, and Home lists the car's fit and the stale exports among its next steps. A new prop goes from New asset to an approved export, and `body-visitor` gets a new animation through `add-animation` run as a task, both without typing a tool name.

**As built (25 Nov 2026).** All eight steps, offline-tested (533 tests, 16 of them new in `test/workflow.test.ts` and `test/routes.test.ts`); every section and tab checked in a browser, in both themes, on a scratch project where a `new-prop` run drew variations (on a fake Ludo), waited for the pick and the review in the web app, and exported. The gate needs the Recycling Centre and a live run. Where the build differs from the steps, or adds to them:

1. **The split.** A script cut `app.js` along its components into 13 page and 8 component modules (by line ranges, adding imports for the names each one uses), so behaviour didn't change; `model.js` and `motions.js` moved into `pages/`. `test/routes.test.ts` loads the real client in happy-dom (with a 2D context that draws nothing) against a real web server and visits every route, including each Asset tab; a page that throws is caught by `PageBoundary` and fails the test. A missing import was checked to fail it. Vitest aliases `/render/` to `web/render/` for it.
2. **Stages.** As planned, with these choices. The still is `stand` if drawn, else the default animation, else the first on disk; "in the default direction" means `defaultDirection` or `primaryDirection`. Model is a stage for `object`s and for any asset that has a model; Animated for characters always, and for others only when they have animations beyond the still (a character with only a stand waits at "needs an animation"). Animations count when they have raw or normalised frames in every drawn direction; derived variants don't count. The frames last changed at the newest provenance entry that changes the export (not `export_asset` or `qa_report`). References and scenes: Concept, Still, Approved. `stageContext` reads provenance and briefs once for a list. `exportStateOf` is `Project.exportState` as a pure function of the history.
3. **Next steps.** Levels `you` (waiting on you), `fix` and `next`, sorted in that order. Actions are `{ kind: 'recipe', recipe, args }`, `{ kind: 'page', route }` or `{ kind: 'prompt', text }`; a QA error carries `issue` for Fix this. A pick, review, task or open request comes first; the way forward is left out while a request or a recipe run for the asset is under way, and when a fix above already does the same. Phase 14 added the direction-yaw rule: a still whose `drawnAt` is more than 22.5° from its name. `project_status` keeps one JSON block and adds `nextSteps` (the first ten, as lines).
4. **Recipes.** `defineRecipe({ id, title, description, kinds, inputs, judgement(project, args), estimate(project, args, has), instructions(project, args), steps(project, args) })`. `judgement` is a function, since some recipes need it only sometimes: `fix-loop` with `redraw`, `vehicle-directions` without a model fitted at 0.85 or with `output: 'redraw'`. A step returns `{ note?, waitRequest?, waitJobs?, stop? }`, with `after(request)` once a waited-on request is answered. Runs live in `recipe_runs` (§6.4): a free run finishes before `POST /api/recipes/:id` returns; a paid one returns at once and goes on in the server; `resumeRuns` carries on runs whose request was answered (after a submit or cancel in the web app, and on every `/api/runs` call, which also catches widget answers) or whose jobs finished (collected with a zero timeout), taking each with an atomic `claimRun` so two processes never both do; a running run whose process died is marked interrupted, never re-sent. Paid recipes refuse to start without `budgets.perDayUsd`. A judgement recipe is a queued task of the new kind `recipe` (`brief.recipe`), priced by the recipe (`estimateTask`), its steps in `task_get`, with a bullet in the queue prompt. `new-prop` (prop, object, effect, ui, tile) is variations → pick → normalise → QA (stops on errors) → review (stops unless approved; changes asked for become a task, since nobody is watching) → export. `new-character` and `add-animation` are tasks; `add-animation`'s steps choose `animate_from_model { output: 'video', fitDuration, qa }` when the character has a rig, else `animate_transfer_motion`. `audit-asset` and `what-next` are free. Prompts take every input as a string, coerced by the recipe's schema.
5. **The playbook.** `docs/playbook.md`, added to `files` in `package.json`, read by `playbook()` in `src/mcp/workflow.ts`. Drawn from §9 and the 22 Nov QA round.
6. **The structure.** As the table says, with Settings at the far right of the header and Work's badges counting what waits for you and what's queued or running. Work has three tabs (Waiting for you, Queue, Recipe runs) rather than one long page. Ship adds Export per asset and Export everything (`exportProject`). Settings edits only the two USD caps. Direction shows the cameras read-only (changing them stays with `style_guide_update`).
7. **Tabs.** As planned. The side panel (geometry, fps and mode, Save, Re-normalise, Run QA, approve) stays beside the viewer on every tab, since it works on what the viewer shows; the candidate sets moved to Directions and the Model and references cards to their tabs. Recipe buttons show their estimate; one that needs more inputs than the asset (or Claude's judgement) opens a small form from the recipe's JSON Schema, with a note for Claude. **Finishing** needed `off` on effects and variants (`live()` in `src/core/effects.ts` applies only those that are on; switching re-normalises) and a preview of one effect on the frame before effects (`previewEffect`).
8. **Small ideas.** Fix this is `taskFromQaIssue` (`src/core/annotate.ts`): an `edit` task, queued, scoped to the issue's animation and direction on the stage QA ran on, with a box round the sprite on the frame the message names. Notifications (`useNotifications`, `components/workflow.js`) compare each status poll with the last: a task newly in review or blocked, and a newly finished run; Settings turns them on (the browser asks on that click) and off (remembered in `localStorage`).

**Not done:** editing the cameras in the web app; a Run now for the queue (Phase 15); Character Studio (Phase 13). (The direction-yaw rule came with Phase 14.)

### Phase 13: Character Studio (planned 24 Nov 2026, built 25 Nov 2026)

A **character kit**: a body, a head and slots for parts, with the parts placed on every frame from the rig instead of by template matching, and the head locked so it's the same in every frame. It takes over what `people.py` does in the Recycling Centre, and fixes the gaps, odd overlaps and head drift seen there.

| Symptom | Cause | Fix |
| --- | --- | --- |
| Hair and hats leave gaps in some frames | One still per part per direction; the head bobs, tilts and changes size through the walk | Per-frame anchor tracks from the rig's head bone, refined locally |
| Head size drifts (0.77–0.96 of the stand's) | Ludo redraws the head every frame with its own proportions | Head lock: the canonical head composited at the anchor |
| Accessories overlap oddly | One draw order for every direction; hat and hair drawn whole | Z-order per slot per direction; occlusion rules between slots |
| Held items | Attachment points are per asset | A `held` slot following the wrist joint |
| Outfit variety | Tint keys found by HSV bands in `people.py` | Tint masks exported as layers |

**The kit** is an asset of a new kind, `kit` (`AssetKind`, `src/core/schema.ts` line 602), with a `kit` record:

```json
"kit": {
  "bodies": ["body-staff", "body-visitor"],
  "head": { "asset": "head-base", "neck": { "x": 240, "y": 339 }, "scale": 3 },
  "slots": {
    "hair": { "directions": "all", "z": { "default": 2, "n": 2 }, "mask": "masks", "tint": "tint" },
    "hat": { "directions": "all", "z": { "default": 3 }, "clips": ["hair"], "tint": "tint" },
    "face": { "directions": ["s", "sw", "w", "e", "se"], "z": { "default": 1 }, "mask": "masks-face" },
    "held": { "joint": "rightHand", "z": { "default": 4, "n": -1, "nw": -1, "ne": -1 } }
  },
  "parts": { "hair-messy": { "slot": "hair", "asset": "head-parts", "animation": "hair-messy" } },
  "rules": { "excludes": [["hat-cap", "hair-bun"]], "underHat": { "hair-long": "hair-long-under-hat" } },
  "tints": { "tint": { "hue": [48, 170], "saturation": [0.25, 1] }, "skin": { "hue": [8, 45], "saturation": [0.12, 0.72], "value": [0.62, 1] } },
  "anchors": { "<body>": { "<animation>": { "<direction>": [{ "x": 0, "y": 0, "scale": 1, "rotation": 0 }] } } }
}
```

`slots` and `tints` are `people.py`'s `PART_KINDS`, `SKIN`, `GREEN` and `BODY_BANDS` as data; `BORROWED` and `SKIPPED` become per-part overrides.

**Steps:**

1. **Kit record and tools.** The schema above; `src/core/kit.ts`; `kit_create` and `kit_update`. Parts point at existing assets (`head-parts`' animations today), so nothing is redrawn to start.
2. **Anchor tracks from the rig.** For each body, animation, direction and frame:
   - Project the head and neck joints through the asset's camera from the rig's pose at that frame (`poseRigWithMotion` and `rigLandmarks`, `src/core/rigmodel.ts` lines 340 and 930; the performance comes from the animation's `action`, `model:motion:<id>`). That gives a position, a scale (from the head bone's projected length against the stand's) and a tilt.
   - Refine by matching the stand's head in a small window round that seed (±8% scale, a few pixels), since Ludo follows the guide closely but not exactly. This is `people.py`'s `HeadFinder.find`, narrowed: it searched scales 0.62–1.12 over the whole frame.
   - Bodies with no rig fall back to the full search. Tracks are kept on the kit and drawn on the Asset page as the per-frame point attachment keyframes already use (`src/core/attachments.ts`).
3. **Head lock.** For every body frame, mask the drawn head out (the stand's head mask, moved by the anchor, grown by a few pixels) and composite the canonical head at the anchor. The head is then exactly the stand's in every frame, so the head-ratio check can't fail and parts painted on that head always fit. A seam at the neck is the risk: the head keeps a skin-coloured overlap below the neckline (as the cut-out export underpaints, `src/core/cutout.ts`), and the collar belongs to the body. `lock: false` per body turns it off.
4. **Parts that don't leave gaps.**
   - **Overlap skirt:** each part is cut with a few pixels of underpaint inside its edge, so an anchor error under a pixel never shows the scalp.
   - **Z-order per direction** from the slot, overridable per part: a ponytail behind the head facing `s` and in front facing `n`; a held box in front facing `s` and behind facing `n`.
   - **Occlusion:** a hat's `clips` removes the clipped slots' pixels above its brim; a part can name an `underHat` variant.
5. **Add part.** `kit_part_add { slot, description }`: a brief, then a masked edit on the head per direction (the slot's mask region, `edit_image` with the head still), then the automatic cut against the bare head (`people.py`'s `cut_part`: keep only what changed inside the mask), then the tint keys. Paid; also a recipe from Phase 12.
6. **Posed stills from the rig** (noted in the QA round as not done). For a motion that starts away from the stand pose (a carry), warp the stand still's limbs along the rig's bones into the motion's first pose, using the cut-out code (`cutParts`, `cutout.ts` line 254), as a better start for Ludo's transfer than a redrawn still.
7. **The combination sweep.** `kit_sweep { count }` (free): composite `count` random villagers by every frame of every animation and direction, and flag scalp showing between a part and the head, parts outside their slot's region, a z conflict (a hat drawn under hair), and an anchor that jumps between frames. Results are numbered marks (`annotate_frames`), each with a Fix this button.
8. **The Studio page** (`#/studio/<kit>`, `web/pages/studio.js`):
   - **Left:** bodies, slots and parts, with thumbnails.
   - **Centre:** a live composite playing any animation and direction, with Roll (a random villager) and onion skin.
   - **Right:** the selected part's z per direction, clips, tint layer and anchor offset.
   - **Below:** the matrix, every part by every direction, flagged where the sweep found a problem.
   - **Actions:** Add part, Add animation (to every body), Sweep.
9. **Export.** `export_asset` on a kit writes the bodies (head-locked frames) as today; the parts as one atlas; the anchors as per-frame attachment points on each body (`attachmentPointKeyframes`, `src/export/export.ts` line 115, which `sprite` already moves); z per direction and the slot rules as a `<kit>-kit` JSON item; and tint masks as layer sheets aligned cell for cell with the colour sheet, as the normal map sheets are. A small `KitSprite` runtime (like `CutoutSprite`, `web/cutout-runtime.js`) draws a chosen villager.

**Gate:** The Recycling Centre's `villager` kit holds both bodies, `head-base` and the 17 parts in `head-parts`. The game loads its export, and `people.py`'s head finding and part cutting are deleted (`pack.py` reads the kit export). 100 random villagers pass the sweep in every frame of stand, walk and carry-walk in all 8 directions, and every head-locked frame's head ratio is 1.00 by construction.

**As built (25 Nov 2026).** All nine steps, offline-tested (541 tests: `test/kit.test.ts` on a rigged mannequin, plus the routes, tools and recipe tests). Tried, free and local, on a copy of the Recycling Centre's bodies, `head-base`, `head-parts` and masks in the scratchpad (the game repo untouched): the 17 parts cut in 11 s; anchors for 330 body frames from the rig in about 90 s, every one seeded by it; the heads locked in 20 s; 100 villagers swept over 26,400 frames in about 140 s with no scalp gaps; the Studio checked in a browser on it. 30 of the 100 failed, on 5 redrawn source views (below) and 9 anchor jumps of 3.6–5.8 px (a typical step is 1.4 px), not yet looked into. Where the build differs from the steps, or adds to them:

1. **The record.** As planned, plus `cut` (`threshold` 0.09, `minArea` 250 head px, `exclude`: colour bands never in a part), `bodyTints`, `lock`, `skirt`, `joints` (per-frame points for joint slots), a slot's `chance` (for random villagers) and a part's `offset`. The kit asset takes the head's canvas, directions and mirroring, with the neck as its pivot; `normalise_frames` on a kit cuts its parts again.
2. **Anchors.** `projectRigJoints` (`rigmodel.ts`, which the hands check now uses too) projects the rig's joints at a frame of the animation's motion; they're mapped onto the drawn frame through the two figures' boxes, and corrected by how far the rig at rest lands from the stand's measured neck. The neck point is `people.py`'s: the middle of the narrowest row a quarter to half way down, measured on the stand. `findHead` (`src/image/kitops.ts`) matches the stand's head and a 6 px ring above the neck: ±6 px and ±8% round the seed, widened up to four times while the best is at an edge of the scales; then the rig's tilt, half of it, or none (on the real art most frames came out upright: Ludo draws heads near level). With no rig, the top half of the figure at 0.62–1.12, coarse then fine. **Flipped directions:** frames are flipped about the pivot's pixel column (x → 2·pivot − x), so a point lands at `mirrorX` = 2·pivot + 1 − x; anchors, joints and the bodies' keyframes in flipped directions are written with it (`exportKeyframes`' own rule is a pixel off for continuous points, so a kit writes them itself).
3. **The lock.** In `normaliseAsset`, after mirroring and before effects (`lockHeads`), so it survives re-normalising. The drawn head is the stand's head mask moved by the anchor, grown 2 px, above the tilted neckline; the bare head goes on above its neck plus `overlap` rows of skin below, never in `cut.exclude`'s colours. `head-base` is the visitor's whole figure: without the exclusion the lock pasted the visitor's hood onto the staff. A frame count that doesn't match the anchors' is left unlocked, with a warning.
4. **Parts.** The cut is `people.py`'s, plus dropping pieces wholly below the neck that are dark or thin (the body's outline in a painting), then the skirt. The kit's flipped parts are flipped across the whole canvas, as the bare head is, so they agree to the pixel. **Redrawn views:** a painting that differs from the bare head over 70% or more of it (`partMismatch`) was redrawn, not painted over the head, and its cut carries the face or outlines; the cut notes it and the sweep reports it as a region issue. In the Recycling Centre: `hair-bob` s and sw, `hair-long` s and n, `hat-beanie` sw (`people.py`'s output has the same faults, in the game's packed heads). A search for a shift and scale that lines them up found none.
5. **Add part.** As planned (`addKitPart`): the edit is put back outside the mask (Phase 11's masked edits), so the cut against the bare head is clean. The recipe `kit-add-part` runs on the server (paint, wait for jobs, cut, a 30-villager sweep).
6. **Posed stills.** `pose_still`: the rig's VRM joints map to the humanoid skeleton's PixelLab labels (the top of the head is past the head joint by twice the neck-to-head length), at rest for the cut and at the motion's pose for the moves, ordered by the pose's own layout. Written at the working scale into raw frames.
7. **The sweep.** As planned, each body frame × part pair once. **Scalp:** skin in a 2 px band outside any of the part (soft edge included), on the bare head (its kept pixels), where the bare head with the part at the same anchor shows none; only runs of 20 px or more count, and more than 15 px is a gap (`SCALP_PX`), since re-sampling leaves scattered pixels along an edge. **Region:** a part beyond its masks (grown by the skirt and 2 px) by more than a quarter of `minArea`, or a redrawn view. **Jump:** more than 2.5 typical steps (at least 3 px) or 6% in size between frames, the loop's seam included. Results are kept as `kit.sweep` (the first 200 issues, `affectsExport: false`); the tool returns a sheet of scalp cases boxed rather than an `annotate_frames` request.
8. **The Studio.** As planned, at `#/studio/<kit>`. Compositing is done in the browser from the API's view (the same rules as `compositeVillager`). Add animation opens the add-animation recipe for the first body (a task).
9. **Export.** As planned; tint masks are grey (the pixel's value) with its alpha; `KitSprite` multiplies each by its colour and draws it over. The head's size and tilt reach the runtime as the distance and angle from `head` to `head-axis` (100 px at the stand's size, `HEAD_AXIS`), since `sprite` keeps its frame private and moves only points. A kit's export leaves out its parts' by-design "missing directions" warnings.

**Not done:** the gate's live half (redrawing the five views, the game reading the export, `people.py` removed); looking into the nine anchor jumps; a KitSprite preview page (the kit's preview plays its parts as a sprite); held items in the Recycling Centre (no joint slot used yet).

### Phase 14: model pipeline, version 2 (planned 24 Nov 2026, built 25 Nov 2026)

A model is only trusted after it's been checked against every still it was made from, at the angle each still was really drawn. Phase 7 checked one still and trusted its name.

**Steps:**

1. **Direction audit (free).** `direction_audit { assetId }`: the yaw and pitch each drawn still was really drawn at. With a model, `fitModelView` (`src/core/models.ts` line 448) runs on every drawn direction's stand still with a whole-turn search. Without one, the tool returns the stills and a rubric for the MCP client's own vision to judge, as `style_guide_derive` does. Results go on the record as `asset.drawnAt: { "<animation>/<direction>": { yaw, pitch, iou, source } }`. The tool offers to rename a still ("`s` is really `sw`") or keep it as a reference at its real angle. The Model page marks each still's real angle on the ring (`DirectionRing`, `web/model.js`).
2. **Model sheets.** Image-to-3D models want level, orthographic views, not the game's three-quarter angle. A `model-sheet` mode for `reference_generate` (`ReferenceMode`, `src/core/refsheets.ts` line 527): front, side and back at pitch 0, one scale and ground line, flat light, a character in an A-pose. Before anything is paid for in 3D, the sheet is checked: equal heights, a side width that fits the front.
3. **A tournament of models.** `generate_model { candidates: [{ provider, model, seed?, views? }, …] }` makes several models in one op, each kept in `modelHistory` (`schema.ts` line 814). The default set: the multi-view generators (`hunyuan3d-mv`, `trellis-multi`, built but untested live) from the sheet, plus Ludo hero or TRELLIS.2 from the front still, about $0.30–1.50 in all. Tripo (on fal) and Ludo's model with `rig: true` join as entrants (both noted as not done in Phases 7 and 9).
4. **Scoring against every still (free).** `scoreModel(project, asset, record)`: fit the model to each drawn still near its audited angle, then score the mean silhouette IoU and colour, the flat-model check (`flatness`, `models.ts` line 253), and invented detail (the back's colours against the back still). The best candidate becomes `asset.model`; the rest stay in the history for `asset_revert`. Phase 7's spike, which never ran, is this scorer run on the car and the baler, and decides the output route per `render`.
5. **The report card.** On the Model page: each original still over its fitted render, its IoU and audited angle, the flat-model numbers, and the generator that won and by how much. One look says whether to trust the model before any directions are rendered.
6. **Blender as a render engine.** `render.engine: 'builtin' | 'blender'` in `atelier.json`. `src/core/blender.ts` runs `blender -b -P scripts/blender-render.py`, a port of `render_glb.py` (orthographic at the asset's camera, `samples`, real size from `--length` or `--size`, a separate shadow pass). The built-in rasteriser (`web/render/raster.js`) stays the default, since it needs no install, and the Model page's live views stay on it. Blender renders land in `raw/` through the same placing code. The shadow pass becomes an option on `drop_shadow` (`type: 'model'`): "Shadows from the model", an idea from scoping Phases 7–9.
7. **What Phase 7 left undone:**
   - seeding the fit from SAM 3D's pose (kept on `model.pose`);
   - several directions per redraw (`perImage`);
   - Qwen-Image-Edit on Replicate as a redraw route;
   - PixelLab's `/image-to-pixelart` for `output: 'pixel'`;
   - on-canvas scale and ground handles on the Model page;
   - painting the texture area to recolour on the Model page, or redrawing it from the still (`model_texture_edit` picks by colour only).

**Gate:** The car becomes 32 directions at 55° whose silhouettes fit its stills at their audited angles at 0.9 IoU or better. They're exported and driven round the game, and `pack.py` reads them in place of `render_glb.py`'s renders. The baler, re-angled to the game's camera, is accepted next to the original (Phase 7's own gate).

**As built (25 Nov 2026).** All seven steps, offline-tested (554 tests: 13 new in `test/phase14.test.ts`, whose Blender test skips where Blender isn't installed). Tried, free and local, on a copy of the Recycling Centre's car in the scratchpad (the game repo untouched): the audit took 5.6 s and found what the review found by eye, `stand/s` drawn at −38.5° (sw) and 14° down, `w` at −87.5°, `n` at 91.5° (e) and 35° down, at 97%, 91% and 98% overlap; its Ludo prop model scored 0.926 (mean overlap 95.7%); Blender 5.3 (snap) rendered eight directions with their shadows in 11 s, at 0.999–1.000 IoU against the built-in renderer at 1° and at 55°. Where the build differs from the steps, or adds to them:

1. **The audit.** `measureStill` (`models.ts`, which `fitModelView` now uses too) fits one still without saving: every 15° of turn and 0–80° of pitch at 64 px, refined, then scale and offset at full size. `drawnAt.yaw` is the fitted turn less the model's front, in the directions' terms. The notes say when the stills' median offset points at the front rather than the stills. Rename (`renameStill`) swaps two directions' raw stills and `drawnAt`, and refuses a direction the asset lacks or flips; the Model page offers it only where it would work. A still more than `DRAWN_OFF` (22.5°) from its name gets a next step (`<asset>:drawn:<key>`).
2. **Model sheets.** Labels `front`, `side`, `back`; the layout defaults to `sheet`. `checkModelSheet`: all three labels, heights within 6%, the side between a sixth and six times the front's width. `generate_model { sheet }` refuses a failing sheet unless `acceptSheet`.
3. **The tournament.** Each entrant is its own `generateModel` op under one `tour_…` id, so the budget checks each and a slow one is left to `job_wait`; when every entrant is in, the round is scored and the best kept, else the result says to run `model_score { tournament }`. The default entrants: fal `hunyuan3d-mv` and `trellis-multi` when a sheet is given, Ludo `hero` (characters) or `prop`, and fal `trellis-2`. **Tripo:** fal's `tripo3d/tripo/v2.5/image-to-3d`, standard textures, turned to match the image, $0.30; untested live. **Ludo `rig: true`:** a credit more, and the rigged GLB is both the model and the rig (`rigRecordFor`, taken out of `importRig`).
4. **Scoring.** As planned; "invented detail" is the colour distance of the still drawn nearest the back (`score.back`), which is in the total like any other still's. The front comes from the still drawn nearest the front, over the whole turn, unless set by hand. **Seeding the fit from SAM 3D:** a model whose front is still the default starts its search at `pose.rotation`'s turn (`poseYaw`).
5. **The report card.** A tab on the Model page (`GET /api/assets/:id/model/report`, from `reportCard`): each still beside the model at its fitted angle, its overlap and angle, the total, the flat-model numbers, and the scored history; buttons audit, score, score the tournament and keep the best, and rename or keep a still the audit flagged. The ring marks where each still was drawn, red when it's off its name.
6. **Blender.** `renderBlender` (`src/core/blender.ts`) runs Blender once for every view of a call, with a JSON job, writing under `.atelier/blender/` (a snap's private `/tmp` is out of reach) and removing it after. `scripts/blender-render.py` places the model as the built-in renderer does: Atelier's ground offset (`groundScene` now keeps it as `scene.offset`) on the glTF's own coordinates, turned on a turntable by front + yaw, an orthographic camera pitched by `rotation_euler` (90° − pitch) with `ortho_scale` the frame's larger side over its scale and `shift_x`/`shift_y` putting the world origin on its pixel. Materials are `render_glb.py`'s (45% emission, 55% diffuse, a white world at 0.55), with `colour.gamma` as a Gamma node. The sun rides with the camera, so its light comes from the style guide's side of the screen in every view. Rigs render built-in, with a warning.
7. **Shadows from the model.** Every render from a static model writes its shadow beside it (`shadow/<animation>/<direction>`, at the working scale): Blender's shadow catcher with the model unseen and the world light off (on, the sky's light blocked near the model greyed the whole ground), or built-in, `renderShadow`: the mesh slid down the light onto y = 0 (the light no lower than 15°) as a mask, blurred a little outside pixel art. A flipped direction's shadow is rendered too, not flipped, since it must still fall away from the light. `drop_shadow { shape: 'model' }` scales them to the canvas as normalise scales model renders, and composites them under the frame at `opacity` (`EffectContext.shadow`); an animation with none of its own uses its direction's from the default animation.
8. **Redraws.** `perImage` lays up to eight renders in a near-square grid with gaps (`redrawSheet`), one edit for them all, sliced back by their cells (`op.redraw.cells`) before each is placed on its own render. **Qwen:** `ReplicateClient.editImage` on `qwen/qwen-image-edit-2511` (`providerStyle.replicate.editModel`), the render (flattened on white) and the style image as `image[]`, PNG out, about $0.03 an image (estimated: the API doesn't publish 2511's price); its opaque result is keyed by `keyBackground` on import. It takes no mask, so masked edits still go to OpenAI, Ludo or PixelLab. **PixelLab:** `model.pixel: 'pixellab'` sends each working-size render to `/image-to-pixelart` with the canvas as its output size (about $0.02, synchronous), placed with nearest scaling; no pixelate recipe is added, and an existing one is warned about.
9. **The Model page.** The fit's canvas has handles: drag the model to move its ground point (the cross), drag the square above it or scroll to scale about the ground point. **Texture painting:** the rasteriser returns each pixel's texture coordinates (`render(…, { uvs: true })`); the Texture tab paints on the lit render of the ring's direction, and the strokes' coordinates, grown by the texels a pixel spans, go to `model_texture_edit`'s code, which turns them into texels to recolour to a colour, a colour picked on the model, or the fitted still's colours, projected through the fit at 3× (only the texels it shows). The Render tab picks the engine.

**Not done:** the gate (the car's 32 directions driven round the game and `pack.py` reading them; the baler re-angled); a tournament run live (no multi-view generator, Tripo, Qwen-Image-Edit-2511 or `/image-to-pixelart` has been called); deciding the output route per `render` from that run; texture painting through the rig's own UVs when they differ from the model's (both GLBs get the same texels).

### Phase 15: the assistant (planned 24 Nov 2026, built 26 Nov 2026)

Claude inside the web app, built on Phase 12's stages, next steps and recipes. With those it can explain, suggest and act, rather than guess what Atelier can do.

**Steps:**

1. **A chat panel on every page** (`web/components/assistant.js`), knowing the route, the asset, the selected frames and any marks drawn on them, and the next steps. It explains what's on screen, suggests prompts, fills in a task or brief, opens pages, and runs recipes and tools.
2. **The server side.** `src/web/assistant.ts` calls the Anthropic Messages API with tool use. Its tools are Atelier's own, through an in-process MCP client like the one the widget preview starts (`src/web/server.ts` line 275).
   - Free tools run at once. A paid tool or recipe is shown with its estimate, and runs only when you confirm in the panel. Budgets apply as everywhere.
   - `ANTHROPIC_API_KEY` in `.env` (`src/core/env.ts`). API use is billed apart from a Claude subscription, so it gets its own provider in the ledger (`src/core/costs.ts`), priced by tokens, and its own caps.
3. **An art QA reviewer.** `qa_review { assetId }`: the contact sheets with a rubric built from the style guide, the references and, for a kit, its slot rules. In a Claude conversation the client's own vision judges it, for free, as with `style_guide_derive`; in the web app the assistant does. Findings come back as numbered marks (`annotate_frames`), each with a Fix this button. It catches what numbers can't: light from the wrong side, a hat that reads as a bowl, a vest that lost its stripes in one direction.
4. **Unattended runs** (an idea from scoping Phases 5–7). `atelier work [--budget <usd>]` runs headless Claude Code (`claude -p`) in the game repo, with its `.mcp.json` and the `complete-queued-tasks` prompt. The Work page's Run the queue now button starts it and shows its progress, and a scheduled run can start it nightly.

**Gate:** In the Recycling Centre, the assistant takes "a fox mascot that waves" from words to an approved export, asking only for picks and approvals, within a $2 budget set in the panel. A queue of three tasks runs from Run the queue now with no conversation open.

**As built (26 Nov 2026).** All four steps, offline-tested (565 tests: `test/assistant.test.ts` against a fake Messages API that streams server-sent events, and a stand-in for Claude Code; the panel in the routes test). The panel, Run the queue now and the settings were checked in a browser against a scripted fake (a free call, a paid call waiting, declined). Nothing has called the API live. Where the build differs from the steps, or adds to them:

1. **The panel.** **Ask Claude** in the header opens it on the right of every page, open from page to page; conversations are kept and listed. Each message carries a `<page>` block: the route, the asset with its kind, size, directions and stage, its first five next steps, the viewer's frame (the asset editor sets it, through `setPageContext`) and the marks drawn there. Replies stream as one JSON event per line (`application/x-ndjson`: text, thinking, tool, tool_result, approval, navigate, usage, error, done); tool calls fold away with their text and pictures; `#/` routes in replies are links. Three suggestions start an empty one. **Stop** aborts the request.
2. **The server side.** As planned, `src/web/assistant.ts` runs Atelier's MCP server in-process (every tool but the widgets' `ui_*` and `web_app`), one call at a time, with an hour's request timeout (the client's default is a minute). The loop is `src/core/assistant.ts`, a manual one on `client.beta.messages.stream`: `claude-opus-5-5`, adaptive thinking (summarised, shown folded), `output_config.effort` (`medium` by default), `fallbacks: 'default'` (server-side fallback on a policy refusal), top-level `cache_control` (the tools, about 40 K tokens, and the system prompt stay cached; the system prompt is fixed per project: the MCP server's instructions and the playbook), `eager_input_streaming` on each tool. Each response goes back whole (thinking blocks included) and conversations are only appended to. A `max_tokens` stop with a tool call runs nothing; a refusal ends the turn. Its own tools: `open_page` (the panel goes there) and `run_recipe`.
   - **Paid calls.** `runOp` asks `project.spendGate` before anything is sent (and before the budget check); the assistant's MCP server sets one that throws until the call is approved, so a paid tool stops exactly where a budget refusal would, with nothing spent. The turn is saved as `pending` (the response's tool calls, the results so far, the call waiting with its estimate: the provider's own, else the ledger's or list price for one job of that kind, said to be the first request of possibly several); Approve re-runs that call with the gate open, Decline tells Claude, and the rest of the turn's calls follow. A recipe with a paid step waits the same way with the recipe's estimate; one needing judgement becomes a task.
   - **Costs.** `ANTHROPIC_API_KEY` is read from `.env` with the other settings, not as a provider key. Each response's usage is priced by `ASSISTANT_PRICES` (cache reads and writes included) and recorded as provider `anthropic`, unit `usd`, estimated. Before each request: `assistant.perDayUsd` (default $5) against today's `anthropic` spend, then `assertBudget` with the last response's cost as the estimate.
3. **Art review.** `qa_review` is one tool both ways (`src/core/review.ts`): without `findings`, the sheets, references and rubric; with them, the review is kept as `asset.review` (not `annotate_frames`, so it outlasts the request and each finding can carry its task) and drawn on its frames. The Overview tab's **Art review** card lists them with Fix this (`POST /api/assets/:id/review-task`), which queues an edit task scoped to the mark's frame with the mark on it, and remembers it.
4. **Unattended runs.** `src/core/work.ts`: `claude -p <the complete-queued-tasks prompt, with the budget, and "never wait on a human step"> --output-format stream-json --verbose --allowedTools mcp__<name>`, in the game project. `<name>` is always Atelier's own config, passed inline (`--strict-mcp-config`, `--setting-sources user`): the game's `.mcp.json` and `.claude/` settings could name any program. Progress lines (each tool called, failed results, the first line of each message) and the final report and cost go in `work_runs`. One run at a time; a run whose process is gone is marked failed. Started by `atelier work [--budget]` (progress printed, Ctrl-C stops it), **Run the queue now** on Work → Queue (budget, Stop, the log as it goes, earlier runs), or this machine's daily time (`queueSchedule`), checked each minute by the web app (once a day, only with tasks queued). The Settings page edits the assistant's model, effort and cap and the queue runs' budget and time.

**Not done:** the gate (live, on the API); measuring what a typical conversation costs (the tools alone are about 40 K tokens, cached after the first call); clearing old tool results from long conversations (their pictures stay in the history, cached but counted); a confirmation before free tools that change things (they run at once, as Claude's do in a conversation).

### The backlog: Phases 16–21 (gathered 24 Nov 2026)

Every idea noted while building Phases 1–10 (the "Ideas noticed", "Follow-ups", "Not done" and "Not used yet" notes in §9 and this section) that isn't built and isn't already part of Phases 11–15. They're grouped by area and in no fixed order. Each item says where its idea was noted and where the code would go, so it can be designed in full when it's picked up.

Already placed in Phases 11–15, so not repeated here: Run now and QA → task, browser notifications, and effect and variant toggles (12); template-matching the stand's head and warping a still's limbs along the rig (13); seeding the fit from SAM 3D's pose, `perImage`, Qwen-Image-Edit, `/image-to-pixelart`, the Model page's handles, painting the texture area, Tripo, Ludo's `rig: true` and shadows from the model (14); unattended runs (15).

### Phase 16: direction memory and templates (built 26 Nov 2026)

Art direction that Claude and the recipes keep using, rather than repeating it in every request. The playbook (Phase 12) holds what's true for every game; this holds what's true for one game or one asset.

1. **Standing direction notes** (noted while scoping Phases 5–7). Notes pinned to an asset or to the style guide ("the staff is always in his right hand") that `buildPrompt` adds to every prompt for it. Kept as `asset.notes[]` and `style.notes[]` (`src/core/schema.ts`), edited on the Asset page's Overview tab and the Direction section, and shown by `task_get`.
2. **Lessons from accepted tasks** (the same note). Accepting a task offers to keep its fix as a standing note, pre-filled from the task's instructions and Claude's summary.
3. **Task templates** (the same note). Saved instructions you reuse, such as "our walk: 8 frames, contacts 0 and 4, these beats", in `art/templates/<id>.json` (checked in like tasks), picked in New task and New asset. Recipes (Phase 12) can take a template as their inputs.

**As built (26 Nov 2026).** All three steps, offline-tested (573 tests: `test/direction.test.ts`, the routes test's notes, templates and lesson card); the Overview tab's notes, the Direction section and New task's templates checked in a browser. Where the build differs from the plan, or adds to it:

1. **Notes.** Kept as `directionNotes` on the style guide and on assets: the style guide already had `notes`, a free-text field never sent to providers, so it stays as it was. A note is `{ id, text, prompt, kinds?, task?, by, at }`: `prompt: false` keeps one for Claude only (a name, a reason), and a style guide note's `kinds` limits it to some kinds of asset. `buildPrompt` puts the ones that apply after the description as "Always: a; b", before the style and the negatives, so every image prompt for the asset carries them (a prompt with no asset, such as a reference sheet, gets the style guide's for every asset). `task_get` lists them as `directionNotes`, the assistant's page context as "Standing notes", and the MCP instructions mention `direction_note`, which Claude uses to pin one when told something should always hold. They're edited on the Overview tab (the asset's own, with the style guide's that apply shown beside them) and the Direction section (with the kinds), each with an in-prompts switch; changes leave the export as it was.
2. **Lessons.** The Task page of an accepted (done, not rejected) task shows **Keep this as a standing note?**, pre-filled with the first paragraph of your instructions, with Claude's summary to switch to, on the asset or the style guide. Kept notes carry the task's id; the card stays away once one does, or once dismissed.
3. **Templates.** `art/templates/<id>.json`: a title, description, kind, instructions, an assetless scope (stage, animation, directions), a brief's animations, a policy, and a recipe's inputs (`{ id, args }`). New task has **From a template** (it fills the empty fields, its instructions before yours) and **Save as template**; New asset's animations have both (a brief's animations); a recipe's form has **Inputs from a template** (only that recipe's; what you type wins) and **Save inputs as a template**. `task_create { template }`, the web app's recipe route and the assistant's `run_recipe` take one; the MCP prompts don't, since their arguments are strings.

**Not done:** templates for the MCP recipe prompts; suggesting a note when Claude notices the same fix twice.

### Phase 17: tiles and scenes (built 26 Nov 2026)

1. **Chained tilesets** (noted while building Phase 2, step 4). Two terrain sets that share a terrain match along it: generate water → sand, then sand → grass with the first set's sand tile as `lower_reference_image` (PixelLab, `src/providers/pixellab.ts`). `generate_tileset { chainFrom: <tileset> }` picks the shared terrain's pure tile.
2. **A tile picker page** (the same note). Every tile of a tileset in a grid, with its fields (`solid`, `water`, custom) edited by clicking or painting across tiles, written to `tileset.tiles.<tile>.fields`.
3. **`/create-tiles-pro`** (noted in §9.1 and Phase 2). PixelLab's hex tiles, roads and building kits. Isometric stays a non-goal (§1).
4. **Scene layout as a map** (noted while building Phase 2, steps 1–2 and 4). `extract_objects` already knows where each prop stood in the mockup (its provenance note). Keep the positions on the props, and export the scene as a tile-map object layer, so a mockup becomes a level layout.
5. **Matting a whole mockup** (noted while building Phase 2, steps 1–2). `extract_objects { matte: true }` runs `remove_background` on a fully opaque mockup first, for when separate objects are wanted without paying for layers.
6. **The layer picker in the web app** (noted while building Phase 2). Phase 10 built it as a widget on `extract_objects { dryRun }`. The same picker, from `web/ui/objects.js`, on a scene's Asset page.
7. **Scenes in 3D** (noted while scoping Phases 7–9). SAM 3D Objects lays out several objects from one image with their poses, so a mockup could become a 3D blockout, with each prop rendered at the game's camera.
8. **Tiles from models** (the same note). A wall or cliff module rendered at the game's view into a tileset's tiles, through Phase 7's renderer.

**As built (26 Nov 2026).** All eight steps, offline-tested (582 tests: `test/scenes.test.ts` against fakes of PixelLab's tileset and tiles-pro endpoints, fal's SAM 3D with several objects and Replicate's matting; the routes test's Tiles tab and scene card); the Tiles tab and the scene card checked in a browser. Where the build differs from the plan, or adds to it:

1. **Chaining.** PixelLab's own way to chain is the earlier set's base tile id for the shared terrain (`lower_base_tile_id`, from its `metadata.terrain_ids`), so tileset imports now record them (`tileset.provider.pixellab.terrainIds`, by terrain name), and a chain sends both that id (when known) and the pure tile as `lower_reference_image` (or upper, with `chainAs`). The shared terrain keeps its name in the new set, so one autotile lookup covers both; chained into the same asset, the tile it already has is kept.
2. **The tile picker** is the Asset page's **Tiles** tab (tilesets have no Directions or Animations tab): every tile with its fields, corners, mask and model in its tooltip; a field and a value (`true`, `false`, numbers and words parsed), painted across tiles by clicking or dragging, Erase, Save (`PATCH /api/assets/:id/tiles`, fields replaced whole per tile).
3. **Tiles pro.** `generate_tiles_pro` (the API calls it `/create-tiles-pro`; read from PixelLab's OpenAPI spec, not run live): a background job polled as others, then `GET /tiles-pro/{tile_id}` (`storage_urls`, downloaded; `tile_rules`). Names: corner rules become Wang tiles with terrains (PixelLab's `[feature, background]`, ours lower first); edge rules on squares `<name>-<n e s w>`; other masks `<name>-<bits>`; plain tiles `<name>-<n>`. The first tiles of a new asset set its canvas (PixelLab works out a hex's height). Isometric stays out.
4. **Scene layout.** `tile-map` has no object layers (its layers are tile grids only: checked in the `tile-map` package), so the layout is a JSON content item of its own, `<scene>-layout` (`{ scene, width, height, objects: [{ id, sprite, x, y, z }] }`, game px), added by `export_asset` on a scene and by `export_project` (even for a scene with no frames of its own). Props keep `placement` from `extract_objects` (into assets).
5. **Matting.** `extract_objects { matte: true }`: background removal through `runOp` (kind `layers`, so the spend gate and budgets apply) on the whole mockup, kept as a one-layer set marked `matte`, which later calls reuse. Refused for an image that has transparency already.
6. **The picker** is the same `web/ui/objects.js` component on a scene's Overview tab (**Objects in this scene**), fed by `POST /api/assets/:id/objects` (a dry run with thumbnails, then the cut); the layout is listed below it.
7. **Scenes in 3D.** `scene_blockout`: SAM 3D Objects with one mask per placed prop (its layer's alpha inside its box). fal's documented output: `model_glb` (all of them), `individual_glbs` and `metadata` (`object_index`, rotation `[x, y, z, w]`, translation, scale); the scene's model is the combined GLB, each prop's model its own object, with its metadata as `pose`. The poses' frame isn't documented; they're kept, not applied.
8. **Tiles from models.** `tile_from_model`: the model's outline on screen over every turn sets one scale (the tile's width or height) and one ground point, its lowest point on the bottom edge (a deep module reaches below its ground point at a pitch; `anchor: 'center'` for flat ground).

**Not done:** live runs of tiles pro, chaining by base tile id and SAM 3D with several masks; drawing a hex grid in the export (tile-map is square only); applying SAM 3D's poses to lay the props out in the scene's own render.

### Phase 18: motion and animation (built 27 Nov 2026)

1. **Blending motions** (noted while building Phase 4). A transition from one motion into the next (walk into carry-walk) for cut-outs and model renders: a cross-fade over n frames between the last pose of one and the first of the other, in `src/core/motions.ts`.
2. **Video → motion** (noted while scoping Phases 7–9). Motion capture from a phone video or a generated video, with a pose tracker (GVHMR, or SAM 3D Body on each frame), into the motion library.
3. **Writing VRMA** (not done in Phase 8). `motion_export { format: 'vrma' }`, so a motion can leave Atelier.
4. **Meshy's catalogue as a picker** (not done in Phases 8 and 9). The free list of its 697 animations, searchable on the Motions page, imported with a click (`motion_import { meshy }`).
5. **Orbiting the mannequin** on the Motions page (not done in Phase 8), beyond the eight fixed directions.
6. **Choosing between a prompted clip's candidates** (not done in Phase 9), beyond naming them apart.
7. **Loops that skip part of a stride** (not done in the 22 Nov QA round). A cross-faded loop can have a clean seam and still drop part of a cycle (seen on `cw-a`, 1.4 steps). Compare the loop's length with the detected period and flag it in `motion_get` and the seam gate.
8. **`/interpolation-v2`** (PixelLab; noted while building Phase 3) as a second provider for `animate_from_keyframes`.
9. **Re-posing by name** (Ludo `/assets/sprite/pose`, noted in §9.2): a still in a named pose, as a start for a transfer.
10. **Quadruped skeletons for the 2D route** (noted while building Phase 3). Phase 9 moves quadrupeds through 3D clips; PixelLab's skeleton animation still only takes humanoid joints, with `templateId` setting depth. A `quadruped` bone set with its own gait, mapped onto them.

**As built (27 Nov 2026).** All ten steps, offline-tested (599 tests: `test/phase18.test.ts` against fakes of fal's SAM 3D Body, PixelLab's interpolation and custom-rig skeleton animation and Ludo's pose; the routes test's Motions page, catalogue, blend and VRMA routes; the rigging test's candidates); the Motions page's orbit, blend, VRMA route and Meshy picker (queuing a task), the Rig card's candidates and Keep, and a quadruped's joints in the skeleton editor checked in a browser. Where the build differs from the plan, or adds to it:

1. **Blending** is `motion_blend` (`blendMotions` in `motions.ts`): a transition saved as a motion of its own rather than a cross-fade baked into either. Over `frames` (default a third of a second) every bone slerps from the first motion's pose to the second's with a smootherstep weight while both keep playing; a one-shot is held at its end (or its start, blended into). Into a loop, the fade lands on the second motion's frame whose pose is closest to the first's at the fade's end, so a walk carries on into a carry-walk without a skipped step, and the result (and the motion's notes) gives the frame to continue from. `include: 'all'` saves both motions around it as one clip. Cut-outs and model renders take it as any motion.
2. **Video → motion.** No hosted video tracker (GVHMR, WHAM, TRAM) was found on fal or Replicate (27 Nov 2026), so `motion_from_video` runs SAM 3D Body on each frame (ffmpeg extracts them, 15 a second by default, at most 60; `submitEach`, one job a frame tagged `frame-<i>`), and `motionFromJoints` builds the motion: the body's own up (hips to neck) and left (right hip to left) set the axes, since the keypoints' frame isn't documented; a capture whose nose and toes point behind is mirrored (left-handed, as camera axes are) and flipped back; each bone swings from its parent to point where its joints do (no twist, which keypoints can't show), the head by its ears and nose; hip heights from the legs' median length; frames with nobody filled from their neighbours, and `smooth` frames either side averaged. Several people: the one whose hips stay nearest. GVHMR's or WHAM's own SMPL output still imports free (`motion_import { file }`).
3. **VRMA** (`vrma.ts`): nodes are VRM's humanoid bones standing in the normalised T-pose (the typical body at 1.7 m), so each rotation track is the motion's own local rotation; the hips carry a translation track; a loop's first frame is written again at its end. It round-trips through Atelier's own VRMA importer (`test/phase18.test.ts`). `motion_export`, and **Download VRMA** on the Motions page (`POST /api/motions/:id/export`, served from `exports/`).
4. **Meshy's catalogue** is a snapshot (`src/core/meshyCatalogue.ts`, made by `scripts/meshy-catalogue.py` from Meshy's docs page): 804 clips listed, of which fal's endpoint takes the 677 humanoid ones (0–696), so only those are kept (its quadruped clips, 1055–1264, are refused by fal). `motion_catalogue` searches it; the Motions page's **Meshy's library** card searches it with previews from Meshy's CDN and queues the paid import for Claude as a task, as the Model page does with redraws, since paid calls from the web app go through Claude, recipes or the assistant.
5. **Orbiting:** dragging across the Motions page's mannequin turns it (left and right) and tilts the camera (up and down); the direction buttons snap; the yaw and pitch are shown.
6. **Clip candidates:** `model_clip` returns its candidates side by side (`candidatesSheet`, one row each); `model_clip_pick` keeps one under the call's name and takes the others off `model.rig.clips` (their GLBs stay). The Rig card plays each with **Keep** (`POST /api/assets/:id/model/clips`).
7. **Stride-skipping loops:** `strideReport` checks a loop's length against the period it repeats on inside itself (more than 15% off a whole number of cycles), and its foot-downs, which in whole strides alternate left and right at an even beat including the one across the seam. `motion_get` says "Stride: SKIPS", `motion_list` marks it, and `checkSeam` refuses paid calls on such a loop unless `acceptSeam`, as for a jumpy seam.
8. **`/interpolation-v2`** is `animate_from_keyframes { provider: 'pixellab' }`, read from PixelLab's OpenAPI spec: a job a pair of keyframes (initial → middle → final), the keyframes, which it doesn't return, put back around its in-betweens (14 a pair for keyframes up to 64 px, 2 above: it picks the count); a loop whose final is its initial drops the copy; keyframes over 128 px are refused. Ludo stays the default.
9. **Re-posing** is `generate_pose`: Ludo's `/assets/sprite/pose` (read from its OpenAPI spec) on each direction's still, a one-frame animation named after the pose. Its `motion_prompt` is kept as the animation's `action`, and `variations` for one direction become candidates.
10. **Quadrupeds:** PixelLab's `/animate-with-skeleton-v3` now takes a custom `rig` (joints by name with parents, near/far sides) and its `/estimate-custom-skeleton` builds one, so the plan's mapping onto humanoid joints wasn't needed. A `quadruped` skeleton (`skeleton.body`, `skeleton.template: 'dog'`) has 17 joints on bones (spine, neck, head, tail, two-part legs) with a four-beat walk, a trot and an idle; its rig is derived from the bones per direction (`pixellabRig`: one root, the side facing the camera near). Its rest poses are fitted to the sprite (`fitRestQuadruped`; PixelLab's estimate reads humanoid joints only) and adjusted in the skeleton editor, which draws its lines. 3D motions and cut-outs stay humanoid.

**Not done:** live runs of every new provider call (SAM 3D Body on video frames, `/interpolation-v2`, the custom rig, Ludo's pose); PixelLab's `/estimate-custom-skeleton` for quadruped rest poses (with our rig and a reference it would only carry our fit across); a video upload on the Motions page (videos go through Claude); blending inside a sprite sheet (the transition is a motion of its own); cut-outs of quadrupeds.

### Phase 19: finishing, cut-outs and export (built 27 Nov 2026)

1. **Collision per direction or animation** (noted while building Phase 2, step 3). An attack's reach box, or a shape that turns with the sprite: `collision` keyed by animation and direction, exported in the same `<id>-collision` item.
2. **Hit flashes on chosen frames** (the same note). `hit_flash { frames }`, so the sheet holds only the frames the game flashes on.
3. **Held items on cut-outs** (noted while building Phase 4). A held sword as one more part on the hand's bone, in `src/core/cutout.ts`.
4. **Attachment points from baked tracks** (the same note). The cut-out's baked hand position as per-frame attachment points, as `attachment_keyframes { joint }` does for frames.
5. **Normals for cut-out parts** (the same note). Each part's normal map, cut from the frame's.
6. **Held items from a model** (noted while scoping Phases 7–9). For model-rendered characters, a held item on the hand bone rendered as its own layer per frame, with its draw order from depth.

**As built (27 Nov 2026).** All six steps, offline-tested (607 tests: `test/phase19.test.ts` for collision and variant frames, the cut-out test's points, held items, normals and `getAttachmentPoint`, the rigging test's held model). All local and free. Where the build differs from the plan, or adds to it:

1. **Collision per animation** is `asset.collisions[animation]`: `shape` for every direction, `directions` one each (`perDirection`; flipped directions mirrored about the pivot's column, `2·pivot + 1 − x`), and `frames` (1-based) it's measured on and applies to. The `<id>-collision` item keeps the asset's shape at its top level, where games already read it, and adds `animations` (frames 0-based) beside it. The preview page and the web app's export player draw the shape that applies on each frame; the Finishing tab lists them.
2. **Hit flashes on chosen frames** are a variant's `frames` (any variant, not only `hit_flash`): one list for every animation, or one per animation. The derived animation holds just those frames and records them (`derived.frames`); its normals come from those source frames; the export adds `<id>-variant-frames` (`{ "walk-hit": { from, frames } }`, 0-based) for the game to swap one in on those frames.
3. **Held items on cut-outs** are parts on a point of a bone (`held`): they ride the point, turn with the bone and are never stretched (scale 1), drawn just after their bone in the part order (or just before, `behind`), with a depth track nudged from their bone's for 3D motions. The image is another asset's still in the same direction, a frame reference or a PNG; `grip` defaults to its bottom middle. They're left out of the rest check against the still.
4. **Attachment points** are `points`: tracks `point:<name>.x`, `.y`, `.rotation` in every motion, and the rest values per direction in the rig; `CutoutSprite.getAttachmentPoint(name)` reads them, flipped directions included.
5. **Part normals** are cut with the same pixel ownership as the parts (and painted into what nearer parts hide, as the colours are), packed in the colour atlas's places into `<id>-cutout-normals.png` with its own atlas item; a part names its `normals`. `CutoutSprite.drawNormals` draws them where `draw` puts the parts, each part's vectors turned by its on-screen rotation (and mirrored for a flipped direction), cached per 64th of a turn. Held items get flat normals.
6. **Held items from a model** are `model_hold` (`model.held`): another asset's model, placed at rest on a bone (`grip`, `offset`, `rotation`, `length` as a share of the character's height) and carried by the bone's world transform from there. `animate_from_model`'s direct and pixel outputs render each as a layer animation `<animation>-<name>` (`layer` on its spec, timed and placed as the body is): the item's own colours, with an alpha that is the share of each pixel where it's the visible surface, from a second render with the body black and the item white. Drawn over the body frame for frame it is in front or behind as it should be, and the game can swap or drop it. The export lists layers in `<id>-layers`; their normals come from their pixels; `render_model` shows the model holding its items.

**Not done:** dragging collision shapes and points in the web app; held items in Ludo's video and PixelLab's keypoint outputs; normals that stretch with a part (only rotation is applied).

### Phase 20: widgets, round two (built 27 Nov 2026)

1. **Painting and posing in the conversation** (Phase 10 step 7). The mask painter, skeleton editor and markup tools as side-panel (fullscreen) widgets, reusing the Phase 6 components.
2. **`look` and `annotate` requests as widgets** (not done in Phase 10).
3. **A fullscreen button** on every widget (not done in Phase 10).
4. **Elicitation** (noted while scoping Phases 5–7). MCP elicitation for small confirmations, such as a run's budget, where the host supports it, and nothing depending on it.

**As built (27 Nov 2026).** All four steps, offline-tested (616 tests: `test/phase20.test.ts` for each new view's data and answer, the fallback, the budget question and the seam question; the routes test renders the web app's mask, pose and annotate request pages, whose components moved). All local and free. Where the build differs from the plan, or adds to it:

1. **The painters are shared, not copied.** The mask painter (`MaskEditor` and its layer helpers), the skeleton editor (`PoseEditor` and its drawing helpers) and the mark drawing (`drawMark`, `simplifyPoints`) moved from `web/components/` into `web/ui/` (`mask.js`, `pose.js`, `marks.js`); the components re-export them, and the request pages wrap them with the web app's API calls, as the widget wraps them with tool calls. Their editor styles (`.editor`, `.stage`, `.maskwrap`) moved into `ui.css`. The web app's markup stays in the asset editor (it also paints masks and paint-overs on any frame); the widget's is a smaller `MarkupEditor` (Pin, Box, Arrow on any frame of a stage, a note on each, drawn with a margin so a badge at the frame's edge isn't cut off).
2. **Views:** `mask` (`human_mask`), `pose` (`human_pose`), `annotate` (`human_annotate`) and `look` (`annotate_frames`, which always made a `look` request; its text and pictures are unchanged). The editors get their pictures from `ui_request` (the frame and any saved mask, or each direction's still and the motions to offer, as data URLs) and play motions on unsaved joints through `ui_pose_preview`; answers go through `ui_request_submit` as the web app's do. Each tells Claude what happened as a message, with the details (the mask's path, the poses saved, the marks) in its context; a `look` closed without a reply goes into the context only, so it doesn't start a turn.
3. **Full screen** is `App.requestDisplayMode`, offered where the host context lists `fullscreen` in `availableDisplayModes` (the widget declares both modes). A link in every widget's header, and a bigger button on the painters while inline. In full screen the host sizes the frame, so the widget stops reporting its height and scrolls inside it; the editors open at a smaller zoom inline (about 360 px across) than in full screen. The preview host (`/widgets`) offers full screen too: the frame covers the page and gets `host-context-changed`.
4. **Elicitation** asks only where the client declares it (form mode, or an empty capability from before modes), times out after five minutes, and on any failure carries on as if it couldn't ask:
   - **A run's budget:** `task_list` with no `budgetUsd`, no run started and no status filter, when there are ready queued tasks that aren't free and no queue plan widget will ask, asks once a session for the run's budget (`work.budgetUsd` suggested). Accepted, it starts the run as `budgetUsd` would.
   - **Refusals the user may lift:** `checkSeam`'s paid refusal and the typical-body refusal throw `NeedsConfirmation` (the same message as before, with the flag that lifts it). `animate_transfer_motion`, `animate_from_skeleton` and `animate_from_model` catch it, ask "… anyway?", and on a yes run again with the flag set, saying so in the result; on a no the error says the user declined and not to pass the flag. Both refusals come before anything is sent, so running again is safe.

**Not done:** whether Claude Desktop's chat offers full screen and elicitation, and how its side panel sizes a widget, is for the QA round; the preview host stands in for both here, and its in-process client has no elicitation (tests cover it). The web app's assistant (Phase 15) doesn't take elicitation either: it asks through its own spend approvals.

### Phase 21: provider endpoints not yet used (built 27 Nov 2026)

Each needs a live trial before it's built in.

1. **PixelLab** (§9.1 "Not used yet"):
   - `style_character_id` on `/create-character-pro`: a new character in an earlier one's style, the natural way to make a kit's bodies alike;
   - `/create-1-direction-object` (`style_images`, 10–25 generations) and the object endpoints, for props in a character's style;
   - `/generate-with-style-v2`, if its output can be fitted to a canvas (its size follows the style images).
2. **Ludo** (§9.2 "Not wrapped yet"):
   - spritesheet edit and adjust, and upscale;
   - `/assets/sprite/directional`, a rigged model's animation rendered by Ludo in every direction. Phase 9 renders locally, so this is only worth it for Ludo's styles.
3. **Directional Sprites from pixel art** (a follow-up from Phase 4): try a pixel source and pixel styles.
4. **Meshy and Tripo directly**, only when something they offer isn't on fal (§12, 3D feasibility study).

**As built (27 Nov 2026).** Every endpoint was called live before it was built in (raw probes in a scratch script, saved; then the built tools on the test projects), and its fakes copy what came back (`test/phase21.test.ts`, 19 tests; 635 in all). Where the build differs from the plan, or adds to it:

1. **PixelLab:**
   - **`styleFrom` on `generate_character`:** the style source's PixelLab character as `style_character_id` (`src/core/styleFrom.ts`, `styleCharacter`). Always pro and 8 directions. The size asked for grows to fit the source's figure (×1.1 wide, ×1.05 tall, measured on its rotations in `sources/`), since a smaller one fails; the result says so. A source with no PixelLab character, or another provider, is refused with the alternative (`styleReferences` with its stills).
   - **`styleFrom` on `generate_image` / `generate_variations`:** on PixelLab, `/generate-with-style-v2` with up to four of the source's stills, each framed in a square of the canvas's longer side at its own pixels (`framedForStyle`), so the images come back at the canvas's size; always candidates, as many as the size gives (`n` is ignored, and the result says so). Elsewhere the stills become the style references. `"<id>/<animation>/<direction>"` names one still. Its candidates show the picker, from `generate_image` too.
   - **Objects:** tried, not built (§9.1): style-v2 fits the canvas and gives more for the price.
   - `quantized_images` (a copy of `images` in pro jobs) is skipped when collecting a job's images.
2. **Ludo:**
   - **`animate_edit`** (`src/core/sheets.ts`): `ludoSheets` finds each direction's `spritesheet_url` in the op's job payload in `sources/`, with its age, length and how it was made (`op.sheetEdit`). Modes `prompt`, `outpaint`, `fix_loop`, `improve`, `adjust` (free) and `rotate` (each new direction from its own still, through `largestSource`). Every mode but `fix_loop` and `adjust` starts from the newest original sheet (a rotation counts as one), as Ludo advises; a sheet older than 7 days is refused before sending; the cost (`sheetEditCredits`) is checked against the budget first; the frame count defaults to the animation's, so a direction from an original sheet matches one re-cut; fps follows the result when the length or count changes. The new sheets import like the originals (`fromAnimation` carried over).
   - **`upscale_image`:** an op of kind `upscale` whose image is kept as `sources/<gen>/upscaled.png` with the still's hash (`op.upscaleOf`); `largestSource` takes it after an exact-fit original, so rotations, models and transfers send it. `raw/` doesn't change.
   - **`animate_from_model { output: 'ludo' }`** (`ludoSheetsFromModel`): the rig's GLB with a `preset` (retargeted by Ludo) or a clip's GLB as `animation_url`, the views turned by the rig's front (`op.viewOf` files them back), `pixel_art` with `resolution` the still's figure height in a pixel game (else `plain_3d`), frames about 10 a second of the preset (from `motion_presets`) or the clip's count, fps from the sheets.
   - **Models renamed:** `ignis` / `ignis-pixel` replace `forge` / `forge-pixel` as defaults (style guide `animateModel`, tool enums, `LUDO_DURATIONS`, `LUDO_MODEL_RATE`); old names still accepted.
3. **Directional Sprites from pixel art:** tried, not built. The pixel hero (a 64×80 still, ×4 nearest-neighbour for Ludo) made a `prop` model that is a flat card: the side view a vertical line, the back the front again (`measureYaw` warned it couldn't tell front from back). The `pixel_art` style itself draws convincing blocks with an outline, but as lossy WebP (about 900 colours) at a block size that doesn't match the canvas, so its stills fitted to 64×80 came out mushy. For pixel art, keep PixelLab's rotations; the pixel styles suit a real 3D model (`output: 'ludo'`), followed by `pixelate`. 6 credits.
4. **Meshy and Tripo directly:** checked, not built. fal carries Meshy's image and text to 3D (v6), rigging and its animation library, and Tripo's image, multi-view and text to 3D, remesh and segmentation. Only Tripo's own rigging (quadrupeds and other bodies) and its animations aren't there, and Ludo's general rig already rigs any body (Phase 9), with 2D quadrupeds since Phase 18. There are no keys for either.

**Not done:** PixelLab's object endpoints and `item_descriptions` packs; `/assets/image/pixel-art` (free) before `ignis-pixel`; `fix_loop`, `outpaint`, `improve` and prompt edits have run only on fakes (adjust and rotate ran live); `output: 'ludo'` with a clip, and in a pixel style on a real model.

---

## 13. Engineering conventions

- **stdout is the MCP transport.** Log only through `log()` (stderr). Never use `console.log` in server code paths. `.env` is loaded with `process.loadEnvFile`, which prints nothing.
- **Never mutate `sources/`.** Every operation writes a new stage and a provenance entry.
- **All persisted JSON goes through the zod schemas** in `core/schema.ts`. Use `.prefault({})` for nested objects with defaults (zod 4).
- **Provider responses are untrusted and loosely shaped.** Parse defensively, save them raw, and keep parsing helpers pure so they can be tested.
- **Tests run without network.** Providers get an injectable `fetch`. `test/pixellab.test.ts` and `test/fakes.ts` (Ludo, OpenAI) have fake servers whose jobs finish on the second poll. Inject clients with `Providers.of({ name: client })`; copy that pattern for every new provider.
- **Every paid call goes through `runOp`** (`core/pipeline.ts`): budget check, `sources/`, provenance, ledger, pending job. Don't call provider generation methods directly from tools.
- **Never block on a human.** `human_*` tools return a URL; `job_wait` collects.
- **Network failures must not lose paid work.** Provider requests go through `fetchWithRetry` (`providers/provider.ts`): idempotent requests retry on any network error, POSTs only when the connection never opened (`NetworkError.sent === false`), so a paid request is never sent twice. `pollJobs` treats network errors, 429s (honouring `Retry-After`/`retry_after`) and 5xx as transient: an op that can't be polled stays pending with the reason, and `collectPending` never throws for a submitted op. Multi-request ops use `submitEach`, which keeps the requests already sent when a later one fails. (QA: a PixelLab outage turned submitted jobs into tool errors.)
- **Pixel exactness matters.** Use the RGBA helpers in `image/raw.ts` (blit, flips, bbox) rather than `sharp` compositing when offsets can be negative or exact placement matters.
- **Paths:** tool inputs are relative to the game project root, and output messages use `project.rel()`.
- **A task's `instructions`, annotations and attachments are the user's** (Phase 5). Claude never rewrites them. It writes in the thread and in `result`.
- **Widgets hold no state of their own** (Phase 10). Anything a widget changes goes through a tool, into the same files and DB as the web app, so the conversation, the web app and the widget always agree.
- **3D axes** (Phases 7–9): +Y up, a model's front faces +Z (direction `s`), and positive yaw turns a figure to face screen-right, as Ludo's camera rotation does (§9.2). Every render that becomes or judges a frame comes from one module (`web/render/raster.js`), in Node and in the web app, so the Model page shows exactly what a tool writes; three.js draws only the orbit view.
- **TypeScript 7** (`tsc` 7.0.2) builds the project. If tooling misbehaves, pinning `typescript@5` is fine.

---

## 14. Open questions

- PixelLab: the `last_response` shape for characters and rotations (see 9.1).
- Ludo: ~~whether Directional Sprites keeps a pixel look~~ (Phase 21: its pixel styles draw blocks, as lossy WebP at their own block size, and a small pixel sprite models as a flat card), and whether `hero` models always come back turned (§9.2). How long `model_url`s last.
- Web app in-process vs. separate: in-process is built, and `atelier web` covers the "no MCP server running" case. Two MCP servers for the same game would both try to serve it; the second takes the next port.
- Palette enforcement for painted styles: `warn` is probably right; `quantise` is better suited to pixel art.
- Replicate: what the safety filter's dropped layers hold (§9.4). The ledger's prices haven't been compared with the billing page.
- ~~Tasks (Phase 5): files or DB rows; attachments checked in; the default `policy.mode`; whether Request changes with nobody waiting always makes a task.~~ Decided when building (§2 "Tasks"): files, attachments checked in, `auto`, always. Revisit the attachments if paint-overs turn out large.
- Paint-overs (Phase 6): which of OpenAI and Ludo keeps the style when redrawing a paint-over, and how far the mask should grow (default about 3% of the frame, `grow` to change it). Needs a live run.
- References: which of OpenAI and PixelLab keeps a character's design across a turnaround and poses, and whether `layout: sheet` or `separate` should be the default (§12 "Reference images"). Needs a live run.
- MCP Apps (Phase 10): does Claude Desktop's chat render Atelier's widget as the preview host does (its CSP for inline module scripts and data-URL images, the export preview's injected scripts, sizing)? ~~Does the Code tab render widgets at all?~~ It does, but can refuse a widget's tool calls (§12 Phase 10). ~~Build when serving, or with esbuild?~~ Decided: linked when served (§12 Phase 10).
- 3D (Phase 7): which output route keeps a painted look across many directions: redrawing renders one at a time, several per image, or neither? How much does each image → 3D model invent of the side it can't see? The step 1 spike answers both.
- ~~3D: headless renders through Playwright's Chromium, or a software rasteriser in Node?~~ Decided when building Phase 7 (§2 "Renderer"): a software rasteriser shared by Node and the browser. Revisit if models get too heavy for it (it's about 1 µs a triangle).
- 3D: check models into the game repo (like `depth/`) or keep them out (like `sources/`)? Generated GLBs run to several MB. Built as checked in (`models/` isn't in the game's `.gitignore`); Git LFS may be worth it for a game with many.
- ~~Motions (Phase 8): JSON as the store, or `.vrma` files with JSON only as a view?~~ Built as JSON (§6.8).
- ~~Motions: what Ludo's transfer motion accepts as `video` (formats, length, size)~~ Seen live (22 Nov 2026): MP4 data URLs of about 26–56 KB (12–25 frames, 384 × 384) are taken. A video of the character's own rig transfers far better than a typical mannequin's; whether a mannequin fitted to the character's rest poses does as well is open.
- Ludo's transfer motion draws its own proportions unpredictably (head width 0.77 and 0.93 of the still's from the same inputs): `qa` retries handle it, but a still in the motion's pose, or a stronger guide, might keep proportions better.
- Motions: how PixelLab's skeleton endpoint copes with keypoints that cross the body (a slash, a turn), and with directions beyond its 8.
- `camera-3d`: fix its projection in the package (§12 "3D: feasibility study"), so that games and Atelier share one camera?
- Cameras per kind (Phase 11): are the Recycling Centre's characters really drawn at about 1°, or do they want their own pitch between that and the world's 55°? Fitting a few more characters will say.
- Recipes (Phase 12): which paid recipes are mechanical enough to run on the server with no Claude, and should that need a `perDayUsd` cap, as planned?
- Head lock (Phase 13): does a composited head read as part of the body at the neck, in painted and pixel styles? Try it on `body-visitor`'s walk before building the Studio round it.
- Anchors (Phase 13): how far does Ludo's transfer drift from the guide's head position, and so how wide must the local search round the rig's seed be?
- Model tournaments (Phase 14): which entrants are worth their cost by default, once the multi-view generators have run live?
- ~~Blender (Phase 14): an optional dependency found on the PATH, or a configured path in `atelier.json`?~~ `$ATELIER_BLENDER`, else the PATH (a path in `atelier.json` was dropped: a cloned game could run anything). Deterministic enough: its silhouettes agree with the built-in renderer's at 0.999 IoU, and scoring and fitting stay on the built-in one.
- The assistant (Phase 15): what a typical session costs on the API (to measure live). ~~Whether `atelier work` should run headless Claude Code or the same API loop as the panel~~: headless Claude Code, as planned, so a run is billed to the Claude account and needs no API key.

## 15. References

- PixelLab API: https://api.pixellab.ai/v2/docs · https://api.pixellab.ai/v2/openapi.json · https://api.pixellab.ai/v2/llms.txt
- PixelLab community CLI map (field names): https://github.com/aviorstudio/pixellab-cli/blob/main/docs/api-v2-cli-map.md
- Ludo API: https://api.ludo.ai/api-documentation · https://api.ludo.ai/api-documentation/openapi.json · https://ludo.ai/llms.txt
- OpenAI Images API: https://developers.openai.com/api/reference/cli/resources/images · pricing: https://developers.openai.com/api/docs/pricing
- Qwen-Image-Layered: https://replicate.com/qwen/qwen-image-layered
- Game components: the `@basementuniverse` packages (`animation`, `content-manager`, `sprite`, `texture-atlas`, `tile-map`)
- MCP Apps: https://modelcontextprotocol.io/docs/extensions/apps · spec https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx · SDK docs https://apps.extensions.modelcontextprotocol.io/api/
- MCP Apps in Claude: https://claude.com/docs/connectors/building/mcp-apps/getting-started · display modes https://claude.com/docs/connectors/building/mcp-apps/display-modes · design guidelines https://claude.com/docs/connectors/building/mcp-apps/design-guidelines
