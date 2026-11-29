# Tool reference

Every Atelier tool, grouped by task, with the parameters you're most likely to ask for. You don't call these yourself (Claude does), but naming a tool or parameter is the most precise way to ask for something. For the full parameter lists, ask Claude, or look at the tools in your MCP client. Every tool also carries MCP annotations (read-only, destructive, open-world) and what it costs, which some clients use to ask before a call.

## Project and style

| Tool | Does | Key parameters |
| --- | --- | --- |
| `project_init` | Creates `art/` | `render`, `projection`, `mirror` |
| `project_status` | Config, style summary, assets with their stages, pending jobs, keys, web app URL, the first ten next steps. Over 25 assets they're counted by kind and stage | `compact` (`true` always counts, `false` always lists) |
| `next_steps` | What to do next (free): what waits for you, what's wrong or out of date, each asset's way to its next stage, each with its recipe or web app page | `assetId`, `limit` |
| `project_config_update` | Edits `art/atelier.json` | `patch`: `budgets`, `export`, `defaults.mirror`, `web`, `render` (`engine`: `builtin` \| `blender`, `samples`), `assistant` (`model`, `effort`, `perDayUsd`, `maxSteps`), `work` (`budgetUsd`). Programs and the daily run's time are set per machine, and refused here |
| `style_guide_get` / `style_guide_update` | Reads / edits the style guide | `patch`: `promptPrefix`, `negative`, `palette`, `resolution`, `references`, `providerStyle` (incl. `fal.model`), `views` (`default` and `byKind.<kind>`: `pitch`, `mode`, `fov`, `directions`; `view` is the same as `views.default`) |
| `direction_note` | Standing notes that go into every prompt: the style guide's (for every asset, or some kinds) or an asset's; lists them with no change (free) | `assetId`, `add` (`text`, `prompt`, `kinds`), `edit` (`id`, `text`, `prompt`), `remove` |
| `style_guide_derive` | Measures reference images and applies the palette, references and scaling; Claude then writes the wording from the images. Proposes each kind's camera pitch from fitted models | `files`, `maxColors`, `name`, `dryRun` |
| `palette_extract` | Builds a palette from an asset or image files | `assetId` or `files`, `maxColors`, `apply` |
| `web_app` | Starts the web app and returns its link, with the token that lets a browser in | |
| resource `atelier://playbook` | `docs/playbook.md`: what testing with real providers taught. Claude reads it at the start of a session | |

**Widgets** ([page 14](14-widgets.md)): where the client renders them (Claude Desktop's chat), `contact_sheet`, `normalise_frames`, `preview_gif`, `qa_report`, `generate_variations`, `human_pick`, `human_review`, `human_mask`, `human_pose`, `human_annotate`, `annotate_frames`, `extract_objects { dryRun }`, `task_list`, `usage_report`, `usage_balance` and `export_asset` also show an interactive view in the conversation, with a Full screen link where the client offers it. The `ui_*` tools (`ui_frames`, `ui_candidates`, `ui_state`, `ui_request`, `ui_request_submit`, `ui_pose_preview`, `ui_tasks_select`, `ui_objects`, `ui_export_preview`) are for those views only: they're hidden from Claude.

**Questions** ([page 14](14-widgets.md#questions-from-atelier)): where the client supports elicitation, `task_list` at the start of a run with no budget asks yours (once a session), and `animate_transfer_motion`, `animate_from_skeleton` and `animate_from_model` ask before a refusal that `acceptSeam` or `confirmTypicalBody` would lift. Elsewhere they behave as below.

## Assets

| Tool | Does | Key parameters |
| --- | --- | --- |
| `asset_create` | Creates an asset | `id`, `description`, `kind`, `canvas`, `directions` (`"8"`, `"4"`, `"side"`, `"1"` or a list), `mirror`, `references` (standing, e.g. `["ref:knight-turn"]`) |
| `asset_list` / `asset_get` | Lists assets / shows one, with its stage (and what the next one needs), frames and jobs | |
| `asset_update` | Edits the record and says what changed | `patch`: `pivot`, `baselineY`, `canvas`, `animations.<a>.fps`/`contacts`, `attachmentPoints`, `status`, `tileset.tiles.<t>.fields`, `references`, `reference.labels`, `model.front` / `model.rig.front` (`{ yaw, source: 'human' }`), `model.colour.gamma`, `view` (the asset's own camera: `pitch`, `mode`, `fov`), `kind`; `full` (also return the whole record) |
| `asset_set_mirror` | Changes mirroring | `mirror`: `"flip"`, `"generate"` or a map |
| `asset_history` | Every generation and operation on an asset | |
| `asset_revert` | Lists generations, or puts one back from `sources/` for free: frames, or a 3D model with its rig | `genId` (leave out to list), `index` for a candidate |

## Generating (paid)

| Tool | Does | Key parameters |
| --- | --- | --- |
| `generate_character` | A still pose in every direction | `extraPrompt`, `seed`, `proportions`, `templateId`, `references` (default: the asset's own), `styleReferences`, `styleFrom` (PixelLab: another character's style, every direction; a pro character) |
| `generate_image` | One still (prop, icon, tile, one direction) | `prompt`, `animation`, `direction`, `transparent`, `seed`, `references`, `styleReferences`, `styleFrom` (PixelLab: candidates in that asset's style, sized to the canvas) |
| `generate_variations` | 2–8 candidates for one still | `n`, `prompt`, `direction`, `references`, `styleReferences`, `styleFrom` (PixelLab: as many as the canvas size allows, e.g. 36 at 40 px) |
| `candidate_select` | Promotes a candidate into `raw/` | `index`, `genId` |
| `generate_rotation` | Turns one still into the other directions. `method: 'proxy'` renders them from a 3D model (Ludo). `method: 'model'` renders the asset's own model at the game's camera, in any number of directions, free unless redrawn | `from`, `animation`, `directions`, `method`, `proxy` (`model`, `style`, `styleParams`, `perspective`, `image`, `backImage`, `redraw`, `rebuild`, `preview`), `directionPreset` (`compass-16`, `yaw-32`), `model` (`output`: `direct` \| `pixel` \| `redraw`, `scale`, `supersample`, `styleImage`, `perImage` (redraws to a call), `pixel` (`local` \| `pixellab`), `engine` (`builtin` \| `blender`); `rig`, `motion` or `clip` and `at` render the rigged model, at rest or posed). Each model render also writes its shadow, for `drop_shadow { shape: 'model' }` |
| `generate_model` | A 3D model (GLB) of an asset from its still: fal (TRELLIS.2, Hunyuan3D, SAM 3D, Tripo, or multi-view Hunyuan3D and TRELLIS) or Ludo (`prop`, `hero`, rigged with `rig`). Warns when a character comes back flat from the side. `candidates` runs a tournament: a model per entrant, scored against every still, the best kept | `from`, `animation`, `image`, `backImage`, `sideImage`, `views: 'auto'` (the asset's own n and w stills), `sheet` (`ref:` a model sheet), `acceptSheet`, `seed`, `provider`, `model`, `rig`, `candidates` (`'default'` or `[{ provider, model, seed?, views?, sheet?, rig? }]`) |
| `animate_from_prompt` | Animates a character or still | `animation`, `action` or `template`, `frames`, `fps`, `mode`, `directions` |
| `animate_from_keyframes` | Interpolates between up to 3 key poses: Ludo (default), or PixelLab's `/interpolation-v2` (14 in-betweens a pair up to 64 px, 2 above; the keyframes put back around them) | `animation`, `direction`, `initial`, `middle`, `final`, `prompt`, `provider` (`ludo` \| `pixellab`) |
| `generate_pose` | Each direction's still redrawn in a named pose, the character kept (Ludo, 0.5 credits a result), as a one-frame animation to start from; Ludo's suggested motion prompt is kept as its action | `pose` (Attack Ready, Defending / Blocking, Jump Preparation, Crouching, … or Other), `description`, `animation`, `directions`, `fromAnimation`, `variations` (2–4, one direction: candidates) |
| `animate_edit` | Changes an animation Ludo drew, from the sheets it returned (accepted for 7 days): `adjust` (free re-cut), `fix_loop`, `outpaint`, `improve`, `prompt`, or `rotate` (the same motion from another view). Edits start from the original sheet | `animation`, `mode`, `directions`, `prompt`, `references`, `model`, `duration`, `frames`, `loop`, `frameSize`, `from`, `fromAnimation`, `fps`, `sheet` |
| `upscale_image` | A still at up to 4× (Ludo, 0.5 credits), kept in `sources/` as the larger picture rotations, models and transfers start from; `raw/` doesn't change | `image` (a frame reference) |
| `animate_transfer_motion` | Puts a named motion, a video's, or a 3D motion on a character (Ludo). A 3D motion is played by the character's own rigged model if it has one, else a mannequin; Ludo is told the guide's length, checked against what its model takes (hydra 3–5 s) before sending; `qa` redraws small heads and jumpy seams with a prompt saying what to keep | `animation`, `preset`, `video` or `motion`, `videoFormat`, `directions`, `frames`, `duration`, `fps`, `mode`, `prompt`, `model`, `fitDuration`, `confirmTypicalBody`, `acceptSeam`, `qa` (`minHeadRatio`, `maxSeam`, `retries`), `sheet` |
| `motion_presets` | Lists Ludo's named motions, free | `search`, `limit` |
| `animate_from_skeleton` | Draws a skeleton's motion, or a 3D motion, on a character (PixelLab) | `animation` or `motion`, `as`, `skeletonId`, `directions`, `frames`, `fps`, `mode`, `templateId`, `acceptSeam`, `sheet` |
| `skeleton_estimate` | Finds a character's joints (0.1 generations a direction with `method: pixellab`; `method: fit` is free, and the only one for a quadruped) | `skeletonId`, `animation`, `directions`, `method` |
| `edit_image` | Edits one frame from an instruction. With a mask, only the masked area is taken from the result; an edit that moved or rescaled the figure is kept as a candidate instead. With `paintover`, redraws rough paint laid over the frame cleanly in its style | `animation`, `direction`, `frame`, `prompt`, `mask`, `paintover`, `grow`, `reference`, `n` |
| `remove_background` | Makes backgrounds transparent | `animation`, `direction` |
| `decompose_layers` | Splits a mockup into layers (Replicate). List the objects in `description` | `image`, `layers`, `description`, `seed` |
| `generate_tileset` | A Wang terrain set or platform tiles (PixelLab) | `lower`, `upper`, `terrains`, `tileSize`, `transitionSize`, `mode`, `sidescroller`, `lowerReference`, `upperReference`, `transitionReference`, `chainFrom`, `chainTerrain`, `chainAs` (join onto another set along a shared terrain) |

Every paid tool takes `provider` (to override routing) and `timeoutSec`.

**References:**

- **`references`** are images of the *subject* (a concept, an earlier design).
- **`styleReferences`** replaces the style guide's `references` for one call (`[]` for none).
- **`styleFrom`** names another asset whose style to draw in (`hero`, or `hero/stand/w` for one still); not with `styleReferences`.
- Both take frame references or paths from the game root. See [Art direction](1-art-direction.md#style-reference-images).

## Skeletons (free)

| Tool | Does | Key parameters |
| --- | --- | --- |
| `skeleton_create` | Makes a skeleton with motion templates, or adds templates to one; `body: 'quadruped'` a four-legged one, drawn by PixelLab from its own joints (a custom rig) | `id`, `body` (`humanoid` \| `quadruped`), `templates`: `walk-8`, `run-6`, `idle`; a quadruped's `quad-walk-8`, `quad-trot-6`, `quad-idle` |
| `skeleton_animate` | Adds or changes a motion | `animation`, `template`, `keys`, `tracks`, `poses`, `easing`, `frames`, `duration`, `mode`, `contacts`, `groundLock` |
| `skeleton_render_guides` | Draws a motion frame by frame, or lays it on the frames that came back | `animation` or `motion`, `assetId`, `directions`, `frames`, `over`: `rest`, `raw`, `none` |

See [Skeletons](8-skeletons.md). `skeleton_estimate` and `animate_from_skeleton` are under Generating.

## 3D motions

| Tool | Does | Key parameters |
| --- | --- | --- |
| `motion_list` | The game's and the library's motions, with length, loop seam (in typical steps; JUMPS above 1.5), loops that skip part of a stride (SKIPS), tags, notes, what each was made from and licence (free) | `where`, `tag`, `search` |
| `motion_get` | One motion's details (seam, the cycle it repeats on, hip drift per cycle, a repeated end frame, whole strides) and a mannequin playing it from four directions (free) | `id`, `assetId` (that character's body), `directions`, `frames`, `sheet` |
| `motion_catalogue` | Searches Meshy's 677 humanoid animations, saying which are already here (free; import them with `motion_import { meshy }`) | `search`, `category`, `limit` |
| `motion_from_video` | Motion capture from a video: ffmpeg's frames, each through SAM 3D Body (fal, about $0.02 a frame), built into a motion | `video`, `id`, `into`, `fps`, `start`, `duration`, `maxFrames`, `smooth`, `tags`, `overwrite` |
| `motion_import` | A file (free: BVH, FBX, GLB, VRMA, SMPL), Meshy's library (paid, through fal) or a skeleton's motion, as a 3D motion | `file`, `meshy`, `fromSkeleton`, `id`, `into` (`library` \| `project`), `clip`, `boneMap`, `inPlace`, `tags`, `license`, `redistributable`, `up`, `overwrite` |
| `motion_edit` | Trims, keeps one whole cycle, loops, mirrors, turns, takes out constant bone turns, retimes or resamples a motion (free); every edit is kept, to undo, redo or revert to the motion as imported | `id`, `trim`, `cycle` (`true` or `{ start, period }`), `loop`, `mirror`, `turn`, `neutralise` (`{ bone: keep }`), `speed`, `duration`, `frames`, `fps`, `inPlace`, `newId`, `saveAs`, `name`, `notes`, `tags`, `history` (`undo` \| `redo` \| `revert`), `sheet` |
| `motion_blend` | A transition from one motion into the next, saved as its own motion: a smooth fade over `frames`, landing on the second loop's closest phase; says which frame of the second to play on from (free) | `from`, `to`, `frames`, `at`, `toFrame`, `include` (`transition` \| `all`), `id`, `into` |
| `motion_export` | Writes a motion as a VRM Animation file (free; default `exports/motions/<id>.vrma`) | `id`, `file`, `rootMotion` |
| `motion_delete` | Removes a motion and its edit history: the game's copy first, else the library's (free; can't be undone) | `id`, `where` |
| `body_estimate` | A character's 3D body, which 3D motions move: from its rest poses (free) or SAM 3D Body (paid) | `assetId`, `method` |

See [3D motions](12-motions.md).

## Animated 3D characters

| Tool | Does | Key parameters |
| --- | --- | --- |
| `rig_model` | Rigs the asset's model (paid: Ludo 1 credit, or Meshy on fal about $0.20), and measures the rig's own front | `type` (`humanoid`, `quadruped`, `other`), `provider` (`ludo` \| `fal`) |
| `model_clip` | Adds a motion made for the rig (paid, Ludo): a preset, or candidates from a prompt, shown side by side | `preset` or `prompt`, `name`, `mirror`, `inPlace`, `variants`, `loop` |
| `model_hold` | Puts another asset's model on a bone of the rigged model (free); `animate_from_model`'s direct and pixel outputs render it as a layer, `<animation>-<name>`, with what the body hides taken out | `name`, `from`, `bone`, `grip`, `rotation`, `offset`, `length`, `remove`; `motion`/`clip` and `at` for the sheet |
| `model_clip_pick` | Keeps one of a prompted clip's candidates under the call's name; the others leave the list (free). Without `keep`, shows them | `keep`, `clip`, `as`, `drop`, `direction` |
| `animate_from_model` | Plays a library motion or a clip on the rig, per direction; `frames: 1` renders a still (rest pose, or posed `at`). `output: 'ludo'` has Ludo render the rig playing a preset or clip in a Directional Sprites style (1 credit a direction) | `motion` or `clip`, `animation`, `directions` (a list or a preset), `output` (`direct`, `pixel`, `video`, `keypoints`, `ludo`), `frames`, `at`, `fps`; video: `prompt`, `fromAnimation`, `duration`, `fitDuration`, `model`, `qa` (`minHeadRatio`, `maxSeam`, `retries`); ludo: `preset`, `mirror`, `style`, `styleParams`, `perspective`; `acceptSeam`, `sheet` |
| `model_texture_edit` | Recolours part of the model's texture, in the model and its rig, by colour range (free) | `select` (`hue`, `saturation`, `value`), `to` or `sample`, `grow`, `dryRun`. On the Model page's Texture tab: painted areas, a colour picked on the model, or the still's own colours |
| `model_share` | Gives an asset another asset's model, rig and clips, front and fit included (free) | `from`, `to` |

`render_model` takes `motion` or `clip` and `at` (0–1) to show the rig posed. The rig is turned by its own front (`model.rig.front`), not the model's. See [Animated 3D characters](13-animated-models.md). `animate_from_skeleton`, `skeleton_render_guides`, `animate_transfer_motion` and `export_cutout` take 3D motions too.

## Importing, cutting out and tiles (free unless marked)

| Tool | Does | Key parameters |
| --- | --- | --- |
| `import_frames` | PNGs or a sliced sprite sheet into `raw/` | `animation`, `direction`, `files` or `sheet {columns, rows \| cellWidth, cellHeight}` |
| `import_tileset` | Slices a tile sheet into a tileset | `file`, `tileSize`, `spacing`, `margin`, `names` |
| `generate_tiles_pro` | PixelLab tiles pro (paid): hexes, octagons, oblique tiles, roads, terrain sets and building kits, with each connectable tile's mask | `description`, `shape`, `feature` (`roads` \| `tileset` \| `building`), `tileSize`, `tileHeight`, `name`, `view`, `outline`, `styleImages`, `building`, `elevation`, `seed` |
| `tile_from_model` | Tiles rendered from another asset's 3D model at the tileset's camera, one per turn (free) | `from`, `tiles` (`name`, `yaw`), `tileSize`, `pitch`, `anchor`, `scale` |
| `extract_objects` | Cuts objects out of layers into props (or `into: "references"`) | `dryRun`, `only` (the objects to keep, by their dry-run number), `names`, `scale`, `sources`, `into`, `mergeDistance`, `minArea`, `minSolid`, `matte` (paid: matte an opaque mockup first) |
| `scene_layout` | Where each prop cut from a scene stands, as the layout the export adds (free) | `assetId` |
| `scene_blockout` | A scene's props built in 3D at once, laid out (paid, fal SAM 3D) | `props`, `seed` |

## Reference images

Art direction for other assets, never exported. See [Reference images](10-references.md).

| Tool | Does | Key parameters |
| --- | --- | --- |
| `reference_create` | A reference from images (free); `split` cuts a sheet into its figures | `id`, `description`, `images`, `labels`, `split`, `append` |
| `reference_extract` | Cuts things out of an image into a reference, by boxes, a mask or a task's marks. Free, unless `cleanup` is `background` or `redraw` | `assetId`, `id`, `description`, `image`, `regions`, `mask`, `taskId`, `marks`, `padding`, `cleanup`, `append` |
| `reference_generate` | Draws variations, a turnaround, poses or anything else from references (paid: PixelLab or OpenAI) | `id`, `from`, `mode` (`variations` \| `turnaround` \| `poses` \| `custom` \| `model-sheet`: front, side and back, level, for image → 3D, checked), `items`, `count`, `directions`, `layout` (`separate` \| `sheet`), `description`, `prompt`, `append` |
| `reference_list` | Every reference and mockup, with its `ref:` names and the assets drawn from it (free) | |

## Processing and QA (free)

| Tool | Does | Key parameters |
| --- | --- | --- |
| `normalise_frames` | `raw/` → `frames/`, with effects | `animation`, `directions` (only these), `align` (`set` \| `frame`), `tolerance`, `sheet` |
| `qa_report` | Every check: pass, warn or fail, with each animation's head width against its stand | |
| `qa_review` | An art review by eye: the contact sheets, references and a rubric from the style guide (and kit rules) to judge; then the findings, kept on the asset with Fix this beside each ([page 17](17-assistant.md)) | `animation`, `stage`; to record: `findings` (`severity`, `mark`: a box or pin with its note), `summary`, `by` |
| `qa_walk_cycle` | Contacts (from the 3D motion, for an animation drawn from one), loop seam, wobble, head and height against the stand | `animation`, `direction`, `sheet` |
| `clean_strays` | Removes detached specks | `dryRun`, `maxShare` |
| `quantise_palette` | Snaps colours to the palette | `palette`, `maxColors`, `stage` |
| `pixelate` | Turns painted frames into pixel art, rebuilt by each normalise | `pixelSize`, `colours`, `remove` |
| `animate_retime` | Changes fps or mode, or resamples | `animation`, `fps`, `mode`, `frames` |
| `contact_sheet` | A labelled image of the frames | `stage` (`raw` \| `frames`), `animation` |
| `preview_gif` | An animated GIF | `animation`, `direction`, `scale` |

## Effects and collision (free)

| Tool | Does | Key parameters |
| --- | --- | --- |
| `outline` | An outline (bake or variant) | `width`, `colour`, `corners`, `inner`, `as`, `name` |
| `drop_shadow` | A ground ellipse, an offset shadow, or the shadow the asset's 3D model casts (`model`) | `shape` (`ellipse` \| `offset` \| `model`), `opacity`, `width`, `height`, `offset` |
| `hit_flash` | `<anim>-hit` variants | `colour`, `strength`, `animations`, `frames` (only some frames: `<id>-variant-frames` says which) |
| `silhouette` | `<anim>-silhouette` variants | `colour`, `opacity` |
| `palette_swap` | A recolour (new asset, bake or variant) | `map`, `tolerance`, `hue`, `saturation`, `lightness`, `as`, `newId` |
| `normal_map` | Normal maps for every frame, rebuilt by each normalise; `method: 'depth'` is paid, once per frame; `method: 'model'` takes the model's own normals for directions rendered from it | `method`, `strength`, `bevel`, `detail`, `relief`, `flipY`, `animations`, `remove` |
| `collision_shape` | A collision shape for the asset, or one animation's own: per direction (flips mirrored), on chosen frames; all in `<id>-collision` | `shape` (`box`, `feet`, `circle`, `polygon`), `animations`, `animation`, `perDirection`, `frames`, `directions`, `direction`, `feet`, `inset`, `maxPoints`, `set`, `remove` |
| `attachment_keyframes` | An attachment point that moves frame by frame in one animation: by hand, or following a skeleton joint; exported as `sprite`'s `attachmentPointKeyframes` | `point`, `animation`, `directions`, `keyframes` (`frame`, `x`, `y`), `joint` (e.g. `RIGHT ARM`), `offset`, `remove` |

All effect tools take `remove: true` to undo.

## 3D models (free once a model exists)

| Tool | Does | Key parameters |
| --- | --- | --- |
| `model_fit_view` | Finds the pitch, turn, scale and offset the still was drawn at, by overlap; sets the model's front unless set by hand, and lifts a texture that renders darker than the still (`model.colour.gamma`). With a front set by hand, searches ±30° round it, then the whole turn if that overlaps under 50%; says when the pitch is far from the asset's camera | `direction`, `animation`, `frame`, `pitch` (fix it), `keepFront` |
| `direction_audit` | The yaw and pitch each drawn still was really drawn at, against the model (`drawnAt`), with each still beside the model at that angle; without a model, the stills and a rubric to judge by eye | `animation`, `directions`, `record` (what you saw, without a model), `rename` (`from`, `to`), `keepAsReference`, `referenceId` |
| `model_score` | Scores the model against every still at the angle it was drawn: overlap, colour, flatness; the report card | `tournament` (its models), `all` (the history too), `pick` (keep the best) |
| `render_model` | The model from any view, as images, without writing frames | `direction` or `yaw`, `pitch`, `mode`, `fov`, `passes` (`colour`, `lit`, `depth`, `normals`, `mask` (white on black), `parts`), `size`, `supersample` |

`generate_model` (paid) is under Generating; `generate_rotation { method: 'model' }` writes the frames.

## Human steps (web app)

Where widgets render, `human_pick`, `human_review`, `human_mask`, `human_pose` and `human_annotate` are answered in the conversation instead, and the answer reaches Claude as a message ([page 14](14-widgets.md)); `annotate_frames` shows its marks there, and a reply comes back as a message.

| Tool | Opens | You |
| --- | --- | --- |
| `human_pick` | The gallery (or the picker widget) | Choose a candidate |
| `human_review` | The asset page (or the review card widget) | Approve, request changes or reject; adjust pivot, contacts and points (web app only) |
| `human_mask` | The mask painter (or its widget) | Paint the area an edit may change |
| `human_pose` | The skeleton editor (or its widget) | Drag joints on each direction's still; try a motion on them |
| `human_annotate` | The asset page, with Pin, Box and Arrow (or the markup widget) | Point at something Claude asked about, with notes; Claude gets the marks drawn on their frames |
| `annotate_frames` | The asset page, with Claude's marks (free; or the marks widget) | See numbered marks Claude drew (or `fromQa: true`: what `qa_report` found), and close it with a note |
| `human_model` | The Model page | Orbit the model, set its front, check and nudge the fit, see every direction, render them, or build a model from boxes; then Done |

## Task queue

Tasks are written in the web app; Claude works through them. See [The task queue](9-tasks.md). Marks, masks and paint-overs are drawn on the asset page; new assets are described with **New asset**; joints and motions are changed with **Edit joints**. A **reference** task is drawn on a reference or a mockup: Claude cuts out what it marks with `reference_extract { taskId }`.

| Tool | Does | Key parameters |
| --- | --- | --- |
| `task_list` | Queued tasks in order, with estimates and a batch total (free). `budgetUsd` starts a run capped at that spend | `status` (default: claimable; `open`, `all`), `assetId`, `budgetUsd`, `limit` |
| `task_get` | The whole task, with the scope's frames, annotations, mask, paint-over and references (and a brief's style references) drawn. Attachment paths come ready to pass to tools | `id` |
| `task_claim` | Claims a task for this session: baseline, snapshot, and tags everything done for it | `id` |
| `task_update` | Writes in the thread, or blocks with a question, writes a plan, or releases the task | `id`, `message`, `block`, `plan`, `release` |
| `task_complete` | Hands the task back for review, with a before/after sheet | `id`, `summary`, `generations`, `requests` |
| `task_create` | Adds a task, as a draft unless you asked for it to be queued | `kind`, `title`, `assetId`, `scope`, `instructions`, `mode`, `maxUsd`, `dependsOn`, `queue`, `template` (fills what's left out) |
| `template_list` / `template_save` | Task templates in `art/templates/`: list them, save one, or `remove` it (free) | `id`, `title`, `description`, `kind`, `instructions`, `scope`, `animations`, `policy`, `recipe` (`id`, `args`), `remove` |
| prompt `complete-queued-tasks` | The queue run's protocol, for clients that list prompts | `budgetUsd`, `assetId`, `limit`, `tasks` |

A **recipe task** (kind `recipe`) comes from a recipe button that needs Claude's judgement; `task_get` shows the recipe's steps. **Fix this** beside a QA issue queues an `edit` task scoped to the frames it flags.

## Recipes (prompts)

Each is a slash command in clients that list MCP prompts, and a button in the web app. See [page 15](15-workflow.md).

| Prompt | Does | Arguments |
| --- | --- | --- |
| `new-prop` | Variations → pick → normalise → QA → review → export | `assetId`, `count`, `prompt` |
| `new-character` | Stand still → every direction → review | `assetId`, `references`, `notes` |
| `add-animation` | A new animation from a 3D motion played on the character (its rig's video for Ludo), with `qa` retries, then normalise and QA | `assetId`, `animation`, `motion`, `prompt`, `frames` |
| `fix-loop` | `motion_edit { cycle }`, then optionally redraw what was drawn from it | `motion`, `saveAs`, `redraw`, `assetId`, `animation` |
| `vehicle-directions` | Every direction from the asset's model at its camera | `assetId`, `directions`, `output` |
| `audit-asset` | QA, the mirror check, the export's state, the next steps | `assetId` |
| `what-next` | The project's next steps | |

## Character kits

See [Character kits and the Studio](16-character-kits.md). All free except `kit_part_add`.

| Tool | Does | Key parameters |
| --- | --- | --- |
| `kit_create` | A kit asset: parts cut against the bare head, head anchors tracked (from the rig), bodies normalised with the head locked | `id`, `bodies`, `head` (`asset`, `neck`, `scale`, `overlap`), `slots`, `parts`, `rules`, `tints`, `bodyTints`, `cut`, `lock`, `skirt`, `track` |
| `kit_update` | Patches the kit; changed parts are cut again; `track` re-tracks anchors and re-locks heads | `id`, `patch`, `recut`, `track` |
| `kit_part_add` | Paid. A new part: masked edits on the bare head through the slot's masks, then cut | `kitId`, `slot`, `name`, `description`, `directions` |
| `kit_sweep` | Random villagers on every frame: scalp, region, z, jump and missing-anchor checks | `kitId`, `count`, `seed`, `animations`, `directions`, `bodies` |
| `pose_still` | The stand still warped along the rig's bones into a motion's pose, for `animate_transfer_motion { fromAnimation }` | `assetId`, `motion`, `at`, `directions`, `animation` |
| prompt `kit-add-part` | The recipe: paint, cut, sweep | `assetId`, `slot`, `name`, `description` |

## Jobs and money

| Tool | Does |
| --- | --- |
| `job_status` | Pending jobs and requests (or one by id) |
| `job_wait` / `asset_collect` | Waits for and imports a job, or all of an asset's jobs |
| `job_cancel` | Cancels a job or request |
| `usage_report` | Spend this session, today and overall, caps, the queue run's budget, and the ledger |
| `usage_balance` | Provider balances (free) |

## Export

| Tool | Does |
| --- | --- |
| `export_asset` | Sheet, content list and preview page for one asset. The web app's **Export preview** page (`#/ship/<id>`) plays the last export through the real packages |
| `export_cutout` | A character as parts on bones, with motions baked for `CutoutSprite` (`animations`, which can include 3D motions, `directions`, `overlap`, `samples`, `points` (named points on bones, read with `getAttachmentPoint`), `held` (items held on a bone, as parts), `normals` (each part's normals, drawn with `drawNormals`), `remove`); `export_asset` repeats it |
| `export_project` | Every asset, plus a combined `exports/content.json` (`onlyApproved`) |

## Frame references

Several tools take a frame as a string:

| Form | Means |
| --- | --- |
| `raw:stand/s` | Raw frame 1 of `stand`, facing `s` |
| `frames:walk/w/3` | Normalised frame 3 (1-based) of `walk`, facing `w` |
| `layers:2` / `layers:<genId>/2` | Layer 2 of the latest (or a given) `decompose_layers` set |
| `ref:knight` / `ref:knight/front` / `ref:knight/2` | Every image of an asset (a reference's images; any other asset's first raw frame per direction), or one by label or number. In a list of references, `ref:knight` expands to all its images |
| `art/style/refs/x.png` | A file, relative to the game root |

Style-guide file settings (`palette.file`, `colorImage`, `styleImage`) are relative to `art/style/` instead.

## Directions

| Preset | Directions | Default mirroring |
| --- | --- | --- |
| `"8"` | `s sw w nw n ne e se` | `ne e se` ← `nw w sw` |
| `"4"` | `s w n e` | `e` ← `w` |
| `"side"` | `left right` | `right` ← `left` |
| `"1"` | `default` | none |
| `"compass-8"`, `"compass-4"` | the same as `"8"`, `"4"` | as those |
| `"compass-16"` | `s ssw sw wsw w wnw nw nnw n nne ne ene e ese se sse` | the 7 east-facing ← their west-facing mirror images |
| `"yaw-32"` | `y000 y011 y023 … y349` (11.25° apart, named by whole degrees) | the 15 between `y000` and `y180` ← their mirror images |

A direction's **yaw** is how far it's turned from facing the camera, positive towards facing screen-right: `s` 0, `se` 45, `e` 90, `n` 180, `w` −90. The 16- and 32-direction presets are for models rendered with `generate_rotation { method: 'model' }`; providers that draw take only the 8 compass directions.

## CLI

The `atelier` command works without Claude. Run it in the game folder, or pass `--project <dir>`.

```
atelier mcp                  run the MCP server (what Claude starts)
atelier web                  serve the web app on its own
atelier env                  create the credentials file if there's none, and say where it is
atelier init [--render pixel|painted|prerendered-3d] [--mirror flip|generate]
atelier status               project summary and which keys are set
atelier normalise <asset>    sheet <asset>    qa <asset>    export <asset>    export-project
atelier usage                spend and caps
atelier balance [provider] [--json]
atelier work [--budget <usd>]  work through the queued tasks with headless Claude Code (page 17)
```

## Files

```
art/atelier.json                      settings: export, budgets, defaults, tasks, web, render, assistant, work
art/style/style-guide.json            the look
art/style/refs/                       reference images and mockups (convention)
art/style/palette.hex, palette.png    palette (from palette_extract)
art/skeletons/<id>.json               a skeleton: bones and motions, shared by characters
art/tasks/<id>/task.json              a task: what you asked, your marks, its thread and result (+ refs/, mask.png, paintover.png)
art/templates/<id>.json               a task template: reused instructions, a brief's animations, a recipe's inputs
art/assets/<id>/asset.json            the asset record (a reference: kind "reference", its images in raw/stand/default/)
art/assets/<id>/raw/<anim>/<dir>/     frames as generated or imported
art/assets/<id>/frames/<anim>/<dir>/  normalised frames
art/assets/<id>/candidates/<genId>/   variations
art/assets/<id>/layers/<genId>/       decompose_layers output
art/assets/<id>/depth/                normal_map depth, kept by frame hash
art/assets/<id>/models/               3D models: generate_model's GLBs, the box editor's, rig-<gen>.glb (rig_model) and clips/ (model_clip)
art/assets/<id>/shadow/<anim>/<dir>/  the model's shadow beside each render (drop_shadow { shape: 'model' })
art/motions/<id>.json                 3D motions this game uses (copied from the library when first used)
art/assets/<id>/masks/                masks from the mask painter
art/assets/<id>/guides/<anim>/<dir>/  skeletons drawn per frame
art/assets/<id>/sources/<genId>/      raw provider requests and responses (gitignored)
art/exports/<id>/                     sheet, content list, preview (and <id>-normals.png, <id>-cutout.png)
art/.atelier/                         provenance log; database (gitignored)
```

Outside the game, for this user:

```
~/.config/atelier/.env   API keys and program paths ($ATELIER_ENV_FILE, $ATELIER_CONFIG_DIR)
~/.config/atelier/schedules.json   this machine's daily queue runs
~/.local/share/atelier/library/motions/   the motion library shared by every game ($ATELIER_LIBRARY_DIR)
~/.local/state/atelier/   running web apps and their tokens ($ATELIER_STATE_DIR)
```
