# The Atelier guide

These pages teach you to use Atelier, from your first character to a finished, exported tileset. Read them in order the first time. After that, use them as recipes: each page opens with what it covers and gives prompts you can copy.

> **Covers Phases 0–2 and the first half of Phase 3** (characters, animation, props, mockups, effects, collision, tilesets, skeletons, export). Nothing here has been run against the live provider APIs yet, so your first runs may hit a response-format detail that needs fixing. SETUP.md §7 explains what to do then. These pages change as Atelier grows, and the [roadmap](#whats-coming) says what's next.

**Before you start:** install Atelier, add at least one API key and connect it to Claude, following [SETUP.md](../SETUP.md) steps 1–6.

| # | Page | You'll learn to |
| --- | --- | --- |
| 1 | [Art direction](1-art-direction.md) | Set up a game's look: style guide, palette, reference images, mockups, budgets |
| 2 | [Characters](2-characters.md) | Generate a character in every direction, animate it, start from your own concept art |
| 3 | [Props, items and scenes](3-props.md) | Make a matching set of props and icons, and cut props out of a mockup |
| 4 | [Tilesets](4-tilesets.md) | Generate autotiling terrain, platform tiles and single tiles, or import a sheet |
| 5 | [Finishing touches](5-finishing.md) | Add outlines, shadows, hit flashes, silhouettes, recolours and collision shapes |
| 6 | [Review and export](6-review-export.md) | Normalise, QA, review in the web app, export and load the art in a game |
| 7 | [Jobs, costs and fixing things](7-jobs-costs.md) | Handle slow jobs, budgets, balances and failures |
| 8 | [Skeletons](8-skeletons.md) | Share one walk between characters, write your own motions, and pose frames exactly |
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
| Replicate | Splitting a mockup into layers; background removal | `decompose_layers`; background removal fallback |

Atelier owns the parts that make the art fit your game: the style guide every prompt is built from, a fixed canvas and pivot per asset, normalising frames so they don't jitter, QA checks, effects, and export in the formats the `@basementuniverse` packages load.

**Every asset goes through the same pipeline:**

```
generate / import  →  raw/      frames as the provider drew them
normalise_frames   →  frames/   fixed canvas, feet on the baseline, effects applied
qa_report / review →  checked and approved
export_asset       →  exports/  sheet PNG + content list + preview page
```

Effects, mirroring and the palette are reapplied every time you normalise, so you can regenerate or tweak anything without redoing the finishing steps.

**Paid calls are tracked.** Every provider call is checked against your session budget, recorded in a cost ledger, and its raw request and response are saved under `art/assets/<id>/sources/`. Long jobs never block: if a provider is slow, the job waits in a database until Claude collects it.

**You stay in the loop.** When a choice needs your eye (which of four designs, is this walk right, which area to repaint), Claude opens Atelier's web app in the built-in browser and waits for you.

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

## Asking Claude well

- **Say "using Atelier"** in your first request of a session, so Claude reaches for the right tools.
- **Give the whole pipeline in one go** when you know it: "generate, animate a walk, normalise, QA, then ask me to review". Claude stops on its own when something needs your decision.
- **Name assets** with short lowercase ids (`hero`, `goblin-archer`, `crate-small`). You'll refer to them later.
- **Describe looks concretely:** colours, materials, silhouette, what's held and in which hand. Leave the art style to the style guide, so it isn't repeated in every request.
- **Describe motion as pose beats:** "left foot forward, arms swinging opposite, slight bob" works better than "walking nicely".
- **Ask Claude to show you:** "show me the contact sheet", "open the preview", "what did that cost?".

The prompts in these pages use `<angle brackets>` for the parts you fill in.

## What's coming

Planned and **not built yet**, so don't expect these to work:

- **The rest of Phase 3:** a skeleton editor in the web app (`human_pose`), so you can drag joints when an estimate is wrong, and QA that flags frames that ignored their pose. Skeleton animation is PixelLab-only so far.
- **Phase 4:** runtime cut-out animation through the `animation` package, normal maps, and 2D → 3D rotation.
- **Smaller gaps:** web app pages for the style guide and history; `style_guide_derive` (a style guide written from reference images); `asset_revert`; `pixelate`; motion transfer from video; chained tilesets that share a terrain.

[SPEC.md](../SPEC.md) §10 and §12 have the full plan.
