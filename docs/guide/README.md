# The Atelier guide

These pages teach you to use Atelier, from your first character to a finished, exported tileset. Read them in order the first time. After that, use them as recipes: each page opens with what it covers and gives prompts you can copy.

> **Covers Phases 0–20 and reference images** (characters, animation, props, mockups, effects, collision, tilesets, skeletons, cut-outs, normal maps, 3D proxy rotation, export, the task queue, drawing on frames to show Claude what you mean, references: cutting things out of mockups and drawing variations, turnarounds and poses from them, 3D models: the game's camera as numbers, models of assets rendered in any number of directions, and the Model page; 3D motions: a library of motions shared by every game, drawn on any character in any direction; animated 3D characters: a model rigged and rendered playing those motions; widgets: picking, reviewing, painting masks, placing joints, pointing things out and previewing inline in Claude Desktop's chat, in full screen if you like, and the small questions Atelier asks you directly; and the workflow: each asset's stage, next steps, and the proven pipelines as recipes, from buttons in the web app or slash commands in Claude; and character kits: many people from a few bodies, one bare head and parts, the head locked the same in every frame; and the model pipeline's checks: where each still was really drawn, a tournament of models scored against every still, Blender renders and the model's own shadow; and Claude in the web app: a panel beside every page, art reviews by eye, and the queue run with nobody watching; and direction memory: standing notes in every prompt, and task templates; and tiles and scenes: chained tilesets, hexes, roads and building kits, tiles from models, the tile picker, and a mockup's layout). PixelLab, Ludo, OpenAI and Replicate have been run live and the exports played in a real game; fal's TRELLIS.2, Ludo's hero model and rig, and the rig's video guiding Ludo have been run live too (on the Recycling Centre's characters); Meshy, SAM 3D Body and fal's multi-view models haven't yet. These pages change as Atelier grows, and the [roadmap](#whats-coming) says what's next.

**Before you start:** install Atelier, add at least one API key and connect it to Claude, following [SETUP.md](../SETUP.md) steps 1–6.

| # | Page | You'll learn to |
| --- | --- | --- |
| 1 | [Art direction](1-art-direction.md) | Set up a game's look: style guide (written for you from a reference image), standing notes that go into every prompt, palette, reference images, mockups, budgets |
| 2 | [Characters](2-characters.md) | Generate a character in every direction, animate it, share motions, start from your own concept art |
| 3 | [Props, items and scenes](3-props.md) | Make a matching set of props and icons, and cut props out of a mockup that keeps its layout (in 3D too) |
| 4 | [Tilesets](4-tilesets.md) | Generate autotiling terrain (chained across terrains), platform tiles, hexes, roads and building kits, tiles from models and single tiles, or import a sheet; paint their game fields |
| 5 | [Finishing touches](5-finishing.md) | Add outlines, shadows, hit flashes, silhouettes, recolours, collision shapes and normal maps, and turn painted art into pixel art |
| 6 | [Review and export](6-review-export.md) | Normalise, QA, review in the web app, export and load the art in a game |
| 7 | [Jobs, costs and fixing things](7-jobs-costs.md) | Handle slow jobs, budgets, balances and failures, and go back to an earlier generation |
| 8 | [Skeletons](8-skeletons.md) | Share one walk between characters, write your own motions, fix joints by hand, animate four-legged characters, and animate characters at runtime as cut-outs |
| 9 | [The task queue](9-tasks.md) | Write tasks in the web app while no conversation is running, mark up frames, paint over them, change joints and motions, brief new assets, reuse instructions as templates, then have Claude do them all with one prompt and a budget |
| 10 | [Reference images](10-references.md) | Cut props or a character out of a mockup by pointing at them, draw variations, a turnaround or poses from it, and draw sprites from those |
| 11 | [3D models](11-models.md) | Set the game's camera, make a 3D model of an asset (or several, scored against every still), audit where each still was drawn, fit it, render it in 16 or 32 directions with one scale (built in or Blender) with its own shadow, and paint its texture or build models from boxes on the Model page |
| 12 | [3D motions](12-motions.md) | Import walks, attacks and dances from motion capture (BVH, FBX, GLB, VRMA, SMPL), Meshy's library or a video into a library every game shares, edit and blend them, write them out as VRMA, and draw them on characters in any direction |
| 13 | [Animated 3D characters](13-animated-models.md) | Rig a character's model, play library motions or Ludo's clips on it (animals too), and render walks, runs and attacks in any direction with normals |
| 14 | [Widgets in the conversation](14-widgets.md) | Pick variations, review assets, paint a mask, place joints, mark up frames, plan a queue run and play exports inline in Claude Desktop's chat (or full screen), with no browser; questions Atelier asks you directly; try any widget on the web app's preview page |
| 15 | [Stages, next steps and recipes](15-workflow.md) | See where every asset is and what it needs next, run the proven pipelines from buttons or slash commands, and find your way round the web app's sections |
| 16 | [Character kits and the Studio](16-character-kits.md) | Make many people from a few bodies, one bare head and parts: anchors from the rig, a head locked the same in every frame, hats over hair, random villagers swept for gaps, and a runtime that draws them in the game |
| 17 | [The assistant, art reviews and unattended runs](17-assistant.md) | Ask Claude beside any page (paid calls wait for your OK), have assets reviewed by eye with Fix this beside each finding, and run the queue with no conversation open, nightly if you like |
| — | [Tool reference](reference.md) | Look up every tool by task, plus frame references and the CLI |

## How Atelier works, in two minutes

**You talk to Claude; Claude uses Atelier.** Atelier is an MCP server: a set of tools that Claude calls for you. You describe what you want in plain words ("make a goblin with a walk cycle"), and Claude picks the tools, reads the results (contact sheets, QA reports) and shows you what matters. You rarely need tool names, but knowing them helps you ask for exactly what you want, so the recipes mention them.

**One game per server.** Atelier works on the game repo Claude is running in. Everything it makes lives in that repo's `art/` folder, so it's versioned with the game.

**Providers draw; Atelier does everything else.** Image generation is sent to a provider:

| Provider | Good at | Used by default for |
| --- | --- | --- |
| PixelLab | Pixel art: characters in 4 or 8 directions, animation, tilesets | `render: pixel` |
| Ludo | Painted and 3D-looking art: images, rotations, animating any still | `render: painted` / `prerendered-3d` |
| OpenAI | Stills, props and masked edits | Fallback when the above aren't set up |
| Replicate | Splitting a mockup into layers; background removal; depth; redrawing model renders (Qwen-Image-Edit) | `decompose_layers`; `normal_map { method: 'depth' }`; background removal fallback; `generate_rotation { method: 'model', model: { output: 'redraw' }, provider: 'replicate' }` |
| fal | 3D models from images (TRELLIS.2, Hunyuan3D, SAM 3D, Tripo) | `generate_model` (Ludo's models are the fallback) |

Atelier owns the parts that make the art fit your game: the style guide every prompt is built from, a fixed canvas and pivot per asset, normalising frames so they don't jitter, QA checks, effects, and export in the formats the `@basementuniverse` packages load.

**Every asset goes through the same pipeline:**

```
generate / import  →  raw/      frames as the provider drew them
normalise_frames   →  frames/   fixed canvas, feet on the baseline, effects applied
qa_report / review →  checked and approved
export_asset       →  exports/  sheet PNG + content list + preview page
```

Effects, mirroring and the palette are reapplied every time you normalise, so you can regenerate or tweak anything without redoing the finishing steps.

**Every asset has a stage** (concept → still → directions → model → animated → checked → approved → exported), worked out from what's on disk. `next_steps` and the web app's Home say what each asset needs next, and **recipes** do the proven routes from a button or a slash command ([page 15](15-workflow.md)).

**Paid calls are tracked.** Every provider call is checked against your session budget, recorded in a cost ledger, and its raw request and response are saved under `art/assets/<id>/sources/`. Long jobs never block: if a provider is slow, the job waits in a database until Claude collects it.

**You stay in the loop.** When a choice needs your eye (which of four designs, is this walk right, which area to repaint), Claude opens Atelier's web app in the built-in browser and waits for you. In Claude Desktop's chat, picks, reviews, masks, joints and marks appear in the conversation instead ([page 14](14-widgets.md)), and full screen gives the painters room.

## Words you'll see

| Word | Meaning |
| --- | --- |
| **Asset** | One thing in the game: a character, prop, icon, tileset or scene. It lives in `art/assets/<id>/`. |
| **Animation** | A named sequence of frames: `stand` (a single pose), `walk`, `idle`, `attack`… For a tileset, each tile is an animation. |
| **Direction** | Which way the sprite faces: `s sw w nw n ne e se` (top-down), `left right` (side view) or `default` (props). |
| **Mirroring** | East-facing directions drawn as flips of west-facing ones. This saves money, but swaps anything held in one hand. |
| **Canvas** | The fixed frame size of an asset, in final game pixels. |
| **Pivot / baseline** | The sprite's origin (where `sprite.position` lands) and the row its feet stand on. |
| **Candidates** | Alternatives from `generate_variations`, waiting for you or Claude to pick one. |
| **Contact sheet** | One image showing every frame, with the pivot (blue cross) and baseline (red line). Claude reviews these. |
| **Job** | A provider call. `gen_…` ids are provider jobs; `hum_…` ids are requests waiting for you in the web app. |
| **Style guide** | `art/style/style-guide.json`: the game's look, applied to every prompt. |
| **Skeleton** | `art/skeletons/<id>.json`: bones and motions shared by a game's characters. |
| **Rest pose** | Where one character's joints are in a direction's still, kept on the asset. |
| **Cut-out** | A character as separate parts on bones, moved by the game at runtime rather than played as frames. |
| **Normal map** | An image the same shape as a frame whose colours say which way each pixel faces, so a game can light it. |
| **Task** | Work you write in the web app for Claude to do later (`tsk_…`). It waits in the queue until a conversation runs it. |
| **Markup** | Numbered pins, boxes and arrows with notes, a mask and a paint-over, drawn on frames to show what you mean. |
| **Paint-over** | Rough paint over a raw frame showing the change you want; `edit_image` redraws it cleanly in the sprite's style. |
| **Reference** | An asset of kind `reference`: images to work from (a cut-out, variations, a turnaround), never exported. Tools point at it as `ref:<id>` or `ref:<id>/<label>`. |
| **View** | The game's camera as numbers, in the style guide: `views.default.pitch` (how far it looks down), orthographic or perspective, and a camera per kind of asset (`views.byKind`), which an asset's own `view` can change again. |
| **Yaw** | How far a direction is turned from facing the camera: `s` 0, `e` 90, `n` 180, `w` −90. |
| **3D motion** | Bone rotations over time for any humanoid (`art/motions/<id>.json`, or the library every game shares), drawn on a character in any direction. |
| **Rig** | A model with a skeleton and skin weights (`rig_model`), so it can play motions and clips. |
| **Clip** | A motion made for one rig by a provider (Ludo's presets and prompted motions), kept with the model. |
| **Model** | A 3D stand-in for an asset (a GLB in `models/`), rendered into frames at the game's camera in any number of directions. |
| **Widget** | An interactive view of a tool's result inside the conversation (MCP Apps), where the client renders one. |
| **Stage** | Where an asset is in the work, from Concept to Exported, worked out from its files and record. |
| **Next step** | What moves an asset on, or fixes it: from `next_steps`, Home, and the Asset page's Overview. |
| **Recipe** | A proven pipeline (`new-prop`, `add-animation`…): a button in the web app and a slash command in Claude. One that needs no judgement runs on the server; the rest become tasks. |
| **Kit** | A character kit (kind `kit`): bodies, a bare head, slots and parts, drawn together in the game by KitSprite. |
| **Anchor** | Where the head is in one body frame: its neck point, size and tilt, found from the rig. |
| **Head lock** | The bare head put back at each frame's anchor when frames are normalised, so every frame's head is the stand's. |
| **Sweep** | Random villagers drawn over every frame and checked for gaps, stray parts, z conflicts and jumps. |
| **Playbook** | `docs/playbook.md`: lessons from the live runs, which Claude reads at the start of a session. |

## Asking Claude well

- **Say "using Atelier"** in your first request of a session, so Claude reaches for the right tools.
- **Give the whole pipeline in one go** when you know it: "generate, animate a walk, normalise, QA, then ask me to review". Claude stops on its own when something needs your decision.
- **Name assets** with short lowercase ids (`hero`, `goblin-archer`, `crate-small`). You'll refer to them later.
- **Describe looks concretely:** colours, materials, silhouette, what's held and in which hand. Leave the art style to the style guide, so it isn't repeated in every request.
- **Describe motion as pose beats:** "left foot forward, arms swinging opposite, slight bob" works better than "walking nicely".
- **Ask Claude to show you:** "show me the contact sheet", "open the preview", "what did that cost?".

The prompts in these pages use `<angle brackets>` for the parts you fill in.

## What's coming

Phases 0–20 are built. Phase 21 is a backlog of smaller ideas ([SPEC.md](../SPEC.md) §12). Still to come, so don't expect these to work:

- **Provider endpoints not used yet:** PixelLab's style-matched characters and objects, Ludo's spritesheet edits and directional renders, each after a live trial.
- **Smaller gaps:** editing per-frame attachment points and collision shapes by dragging on the asset page (they're set through Claude for now).
- **Waiting on live runs:** several provider routes are built but haven't been tried with real credit (fal's multi-view models and Tripo, Meshy, SAM 3D Body, Ludo's clips and `rig: true` models, Qwen-Image-Edit on Replicate, PixelLab's `/image-to-pixelart`, tiles pro and interpolation, quadruped rigs, Ludo's re-posing, motion from video, and the web app's assistant on the Anthropic API). [SPEC.md](../SPEC.md) §9 and §12 list them; they may need small fixes once run. TRELLIS.2 and Hunyuan3D on fal, Ludo's hero model and rig, and Ludo's transfer motion guided by the character's own rigged model have been run live.

[SPEC.md](../SPEC.md) §10 and §12 have the full plan.
