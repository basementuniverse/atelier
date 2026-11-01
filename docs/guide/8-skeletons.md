# Skeletons

**Covers:** sharing one animation between characters, previewing motion for free, writing your own motions, and checking what came back.

**Why use one:** `animate_from_prompt` asks a model to imagine a walk, so two characters walk differently, and a frame can come back in any pose. A skeleton says exactly where every joint goes on every frame. That gives you the same timing and stride across a cast, contact frames that land where QA expects them, and poses you can check *before* paying.

**Status:** this needs PixelLab, and has been run live on two characters, where it worked well: both passed QA on one shared walk. PixelLab calls the endpoint a beta. There's no joint editor in the web app yet, so if an estimate is wrong, re-estimate or use `method: fit`.

## How it works

- A **skeleton** (`art/skeletons/humanoid.json`) holds bones and motions. One file serves the whole game.
- A **rest pose** says where one character's joints are, per direction. It's kept on the asset.
- A **motion** is written once. Atelier works out each direction from the camera angle, and scales the stride to each character's legs. A short goblin and a tall knight share one walk and keep their own bodies.

Left and right mean the character's own, not the screen's. On sheets, the left limbs are blue and the right ones orange.

## Recipe: share a walk between characters

Start from characters with still poses (see [Characters](2-characters.md)).

> Using Atelier, make the humanoid skeleton and find the joints of `**<id>**` and `**<id2>**`. Show me the sheets.

1. **`skeleton_create`** makes the skeleton, with the templates `walk`, `run` and `idle`. It's free.
2. **`skeleton_estimate`** reads the joints from each direction's still. It costs 0.1 generations a direction.

**Check the sheet.** Every joint should sit on the body, and blue should be the character's left. Facing the viewer, that's on the right of the screen. A wrong rest pose gives a wrong animation, so this is the moment to catch it.

> Show me the walk on `**<id>**`.

**`skeleton_render_guides`** draws the motion on the character, frame by frame, for free. Then:

> Animate `**<id>**` and `**<id2>**` with the walk from the skeleton, normalise them and run QA.

**`animate_from_skeleton`** costs 3 generations a direction for 8 frames. Each direction takes about 2 to 5 minutes, and a free-tier account runs one job at a time, so expect Claude to come back later with `job_wait`. If the timeout passes first, Claude is told which directions weren't sent and sends them next.

The walk's contact frames are set for you, so `qa_report` knows which frames should have a foot down.

## Recipe: did it follow the skeleton?

> Lay the skeletons over `**<id>**`'s walk.

`skeleton_render_guides { over: "raw" }` draws what was asked for on what came back. Limbs should sit inside the skeleton's lines. If one direction ignored its pose, redo it: "animate the walk on `<id>` again, facing `w` only".

**"Almost duplicates" warnings:** PixelLab can leave a small step undrawn, so a frame holds. Redo that direction with a new `seed`. If it holds in the same place again, the motion's step there is too small: widen it with `skeleton_animate`, and redraw every direction so they stay one motion.

**An estimate fails:** PixelLab's skeleton service has been seen returning an HTTP 500 now and then, at no charge. Claude is told which directions to run again.

## Recipe: write your own motion

Describe the poses, and check them before spending anything:

> Add a skeleton motion `**wave**`: 6 frames, right arm rising to above the head, then waving twice. Show it to me on a stand-in figure.

Claude uses `skeleton_animate` with key poses, and shows them with `skeleton_render_guides`. Motions are written as seen from the side, facing right:

| Bone | Value | Means |
| --- | --- | --- |
| `thigh_l`, `thigh_r` | 90 | hanging straight down; 70 reaches forward, 110 back |
| `shin_l`, `shin_r` | 0 | leg straight; higher values bend the knee |
| `upperarm_l`, `upperarm_r` | 180 | hanging down; 160 forward, 20 overhead |
| `forearm_l`, `forearm_r` | 0 | arm straight; negative values bend the elbow |
| `torso` | -90 | upright; -80 leans forward |
| `head` | 0 | in line with the torso |

- **`groundLock`** keeps the lowest foot on the floor, so hips bob by themselves. Leave it on unless the character leaves the ground: turn it off for jumps, and for floating or flying.
- **`root.x` and `root.y`** tracks move the whole body, in leg lengths. A jump is `root.y` going negative.
- **Start from a template** to vary one: "make a `limp` from the walk, keeping the right knee stiff".
- **Named poses** (`poses`) let keys reuse a pose, such as `guard` at the start and end of an attack.
- **Several skeletons:** give a game a second one with `skeleton_create { id: "knight" }` when a group of characters needs its own motions.

## Limits

- **PixelLab only, 3 to 15 frames, images up to 256×256.** Longer clips are cheap: 15 frames cost 4 generations, against 3 for 8 frames.
- **Humanoids.** For animals, pass `templateId` (`dog`, `horse`, `cat`, `bear`, `lion`) so depth comes from the right body, but the motion templates are still two-legged.
- **Mirrored directions** follow their source: `e` is a flip of `w`.
- **The frame can grow.** If a limb would leave the image, Atelier adds a transparent margin before sending it. `normalise_frames` removes it, and the asset's canvas doesn't change.
