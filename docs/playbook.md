# Atelier playbook

What the live runs paid to learn, for Claude to read at the start of a session (the MCP resource `atelier://playbook`). Each lesson says what was seen and what to do about it. Keep it short. Add to it after every QA round, and move a lesson out once a tool does the right thing by itself.

Last updated: 25 Nov 2026 (Phase 12), from the QA rounds of 28–29 Oct, 1 Nov and 22 Nov 2026.

## Before spending anything

- **Start with `next_steps`** (free). It says what waits for the user, what's out of date or failing, and each asset's next stage, and it names the recipe for each.
- **Recipes are the proven routes:** `new-prop`, `new-character`, `add-animation`, `fix-loop`, `vehicle-directions`, `audit-asset` and `what-next`. Each one is also a prompt. Follow its steps unless the user asks for something else.
- **Check the camera before any model work.** `style.views` has one camera per kind of asset. The Recycling Centre's characters are drawn nearly level (1°), but its vehicles and props are drawn at 55°. A fit or a render at the wrong camera looks wrong however good the model is. `model_fit_view` says when a fitted pitch is far from the asset's camera.
- **Don't trust a still to face the direction it's named.** The car's `stand/s` was drawn turned 45–60° towards `w`, and from well above. Look at the stills before fitting. A fit that is poor round the named front is searched over the whole turn (Phase 11), and the warning says which of the two is probably wrong.

## 3D models: which generator for which body

| Subject | Use | Avoid, and why |
| --- | --- | --- |
| Hard-surface things: vehicles, machines, crates | TRELLIS.2 (`fal`, the default) | |
| A chibi or big-headed character | Ludo **hero**: it keeps the round head | TRELLIS.2 flattened the head to a disc about a third as deep as it was wide. Its texture also came back far darker than the still (lift it with `model.colour.gamma`, which `model_fit_view` measures). |
| | | Ludo **hero** invents hair on the back of a bald head. Check the back view, and recolour it with `model_texture_edit`. |
| | | Ludo **prop** with a `backImage` returns a paper-thin card. |
| Anything, through Hunyuan3D v2 | Its input is flattened onto white now | It refused a transparent still with a 422 (IndexError). If it refuses, pass another `seed` or switch generator. |

- After `rig_model`, check the rig's front separately from the model's (`model.rig.front`). Ludo's rigging step returns the mesh already turned to face +Z.
- **Audit the stills before trusting their names** (`direction_audit`, free, seconds). The Recycling Centre's car `s` still was drawn at −38° (really `sw`) and its `n` at 92° (really `e`), each at its own pitch (14° and 35° down): a model fitted to "`s`" alone would have been turned 38° wrong. Score a model against every still (`model_score`), not one.
- **Blender and the built-in renderer agree** to 0.999 IoU on the car, so fits and scores (always built-in) hold for Blender renders. Blender's shadows need the world light off in the shadow pass: on, the sky's light blocked near the model greys the whole ground.

## Animation through Ludo

- **Durations depend on the model.** `hydra`, used for videos, takes 3–5 s in half seconds; `ignis` and `ignis-pixel` (which replaced the legacy `forge` and `forge-pixel`) take 1–5 s. A walk loop is often shorter than 3 s. Pass `fitDuration: true`, or stretch the motion (`motion_edit { duration, saveAs }`). A length the model won't take is refused before anything is sent.
- **Frames hold whole cycles only when the length matches.** A 1 s guide played under Ludo's default of about 2 s gave two gait cycles in 16 frames. The game wanted exactly one.
- **Seams first.** Check `motion_get` before any paid redraw. Above 1.5 typical steps the loop visibly jumps, and paid calls refuse it unless you pass `acceptSeam`. `motion_edit { cycle: true }` keeps one whole cycle and spreads the seam's leftover across it (the `fix-loop` recipe). Library Mixamo walks carry a duplicated end frame and drift down about 0.09 hip heights per cycle.
- **Chibi bodies need chibi motions.** Mixamo walks bend the neck forward about 17° (20° for a carry), which reads as a nod on a big head. Remove it with `neutralise: { neck: 0, head: 0.5 }`.
- **Use the character's own rig for the guide video** (`animate_from_model { output: 'video' }`). A transfer from the typical adult mannequin made a chibi walk tall and thin. Without rest poses, a body or a rig, `animate_transfer_motion` refuses a chibi-shaped still unless you pass `confirmTypicalBody`.
- **Retries need different words.** Ludo pulls figures towards its own proportions, unpredictably: 0.77 of the still's head width in one run and 0.93 in the next, from the same inputs. `qa: { minHeadRatio: 0.88, maxSeam: 1.75, retries: 1 }` redraws a failed direction with the proportion clause ("keep exactly the same head size and body proportions as the still, the whole time"). Back views also get "keep the same facing, seen from behind", and loops get the seam clause. By hand, the clause took back views from 0.77 to 0.87–0.89.
- **A carry names both hands.** With the still's arms down and no prompt, Ludo kept the arms at the sides for the whole carry (45 credits). Say where each hand is ("holding a box in both hands at chest height, the left hand under it, the right hand on its side"). `qa_report` checks forward hands, and both hands in front and back views.
- **Mend a sheet before redrawing it** (within 7 days). `animate_edit { mode: 'adjust' }` re-cuts Ludo's own video to another frame count for nothing; `fix_loop` mends only a flagged seam for 1 credit a second; `rotate` draws the same motion from another view (9.1 credits for a 2.2 s wave turned from `s` to `w`), so one good direction can seed the rest with the same timing.
- **Ludo's own renders of a rig span the whole preset.** `walk_forward` is 4 s and several strides; ask for about 10 frames a second (the default) or the walk is choppy.
- **Batch.** Ludo rate-limits with waits of several minutes. Submit every direction and task first (`timeoutSec: 0`), then collect with `job_wait`.

## Images

- **OpenAI: ask for the cut-out in words.** `background: transparent` allows transparency but doesn't ask for it. A lantern came back on a dark backdrop with every pixel at alpha 128–254. A sentence asking for the subject alone, cut out, with no backdrop, gave a clean cut-out at the same price. The client adds that sentence; `qa_report` flags a backdrop either way.
- **OpenAI edits redraw the whole image.** The mask is only a hint. A masked edit is put back on its frame outside the mask. A redrawn figure (rescaled or shifted) is kept as a candidate instead. Ludo with the same mask kept the head but sometimes returned a close-up crop.
- **`gpt-image-1` is gone** (since 23 Oct 2026), and `gpt-image-2` rejects transparency. The defaults (`gpt-image-2.5-flare`, `-sunburst`) are right.

- **A cast in one style: `styleFrom`.** On PixelLab, `generate_character { styleFrom: '<first character>' }` drew a goblin in the dwarf hero's palette, outline and pixel size in every direction (10 generations), and `generate_variations { styleFrom }` gave 36 matching barrels at the prop's 40 px for 15. Better than a style reference image for pixel art.
- **Don't model a small pixel sprite.** A 64×80 pixel still made a Ludo model that was a flat card (no side view). Keep PixelLab's rotations for pixel art; upscale a small painted still (`upscale_image`, 0.5) before rotating or modelling it.

## Scenes and layers

- **The description decides the layer split.** "Cosy fantasy tavern interior mockup" merged objects and gave ghost layers. Listing the objects ("a wooden table, a round wooden stool, a brass lantern, …, stone floor and timber walls") put each on its own layer and left a clean background plate.
- **Seeds repeat exactly, and they matter.** Run two or three seeds (about $0.11 each) and compare the sheets. Layers come in no fixed order, and the safety filter sometimes drops one.

## Character kits

- **Paint parts over the bare head, never redraw it.** In the Recycling Centre, some views in `head-parts` were redrawn as whole heads (hair-bob facing s and sw, hair-long facing s and n, hat-beanie facing sw). Their cuts carried the face and outlines, and the old `people.py` output had the same faults. `kit_part_add` paints through the slot's masks and puts the rest back, so its cuts are clean. `kit_create` and `kit_sweep` name any redrawn view.
- **A bare head cut from one body carries that body's clothes.** `head-base` is the visitor's whole figure, hood included. List those colours in `cut.exclude`, or the head lock pastes the hood onto every body.
- **Ludo draws heads near upright.** The rig's neck may tilt ±11° through a walk, but the drawn heads matched best upright or at half the tilt. The anchors search all three.
- **Track again after any redraw.** A body whose frames changed keeps its old anchors until `kit_update { track: true }`. Its heads stay unlocked until then, and Home says so.

## Checking work

- **Normalise and QA after every change** (`normalise_frames`, then `qa_report`). The asset's stage counts QA only when the QA ran after the frames last changed.
- **Head against the stand, per direction.** In the 22 Nov round, only 4 of 10 carry-walk directions were right first time. The rest were redone for head size, seams or hands. `qa_report` measures each direction's head against its stand.
- **Look at the contact sheet yourself.** QA catches sizes, seams, specks, backdrops and palettes, but not a zombie walk, a head facing the wrong way, or one hand on the tummy.
