# 13. Animated 3D characters

A model of a character ([page 11](11-models.md)) can do more than turn: rigged, it plays motions. Every frame of every direction is then rendered from the same model, with one scale, so a walk in 32 directions stays one character. This page covers:

- rigging a model;
- playing library motions on it (free, once it's rigged);
- clips made for it by Ludo, which is also how animals move;
- rendering frames, normal maps, and handing the motion to Ludo or PixelLab instead.

## How it works

- **A rig is the model with a skeleton.** `rig_model` sends the asset's model to a rigger and keeps the rigged copy beside it (`models/rig-….glb`). The original stays as it was.
- **Library motions play on a humanoid rig for free.** Any motion from the library ([page 12](12-motions.md)) is retargeted onto the rig's skeleton in Atelier, so once a model is rigged, every walk, run and attack you import works on it.
- **Clips are motions made for one rig.** Ludo can retarget one of its presets onto the rig, or make a motion from words. They're kept with the model and play on it by joint name. Animals and other bodies move this way, since library motions are humanoid.
- **Frames come from the model.** The renderer poses the model for each frame and draws it at the game's camera. Normal maps come from the same pose, so lighting follows the motion.

## Recipe: rig a character's model

> Using Atelier, rig `**<knight>**`'s model.

**`rig_model`** (paid) uses Ludo by default (1 credit): its humanoid skeleton for a character, or its general rig for anything else. `provider: 'fal'` uses Meshy instead (about $0.20, humanoids only). The result shows the rig from four directions; it says so if the skeleton isn't a humanoid's, in which case library motions can't play on it but clips can.

The model needs to be a whole figure standing apart: rig it after `generate_model` (and `model_fit_view`, so frames keep the sprite's size).

## Recipe: render a library motion

> Using Atelier, render `**<walk-8>**` on `**<knight>**`'s rig in 8 directions, normalise it and give it normal maps.

**`animate_from_model { motion: 'walk-8' }`** renders each direction's frames (`output: 'direct'`), at one scale with the model's ground point on the pivot, and normalises them. The frame count follows the motion's length at 10 frames a second (`frames` and `fps` change it), and contacts and looping come from the motion.

- **Pixel art:** `output: 'pixel'` renders the same frames and gives the asset a `pixelate` recipe, so they snap to cells and the palette.
- **Any number of directions:** `directions: 'yaw-32'` renders 32.
- **Normal maps:** `normal_map { method: 'model' }` renders each frame's normals in its own pose.
- **Leave room:** a jump rises and a lunge reaches; if a frame touches the canvas edge, the warning says so. Make the canvas bigger, or move the pivot.

## Recipe: animals and other bodies

> Using Atelier, rig `**<wolf>**` as a quadruped, add Ludo's walk preset to it, and render it in 4 directions.

1. **`rig_model { type: 'quadruped' }`** uses Ludo's general rig.
2. **`model_clip { preset: '<id>' }`** (paid, Ludo) retargets a preset onto it. `motion_presets` lists them. Or describe the motion: `model_clip { prompt: 'trots forward', variants: 3 }` returns three candidates, `trots-forward-1` to `-3`; look at them with `render_model { clip, at }` or on the Model page and use the best.
3. **`animate_from_model { clip: '<name>' }`** renders it like a motion.

Humanoids can have clips too: a prompted motion is quick when the library has nothing close.

## Recipe: hand the motion to Ludo or PixelLab

Rendered frames look 3D. To keep a painted or pixel-art look, the motion can guide a provider instead:

- **`output: 'video'`** (Ludo, painted styles): the character's own model playing the motion, rendered at each direction's view, becomes the video for Ludo's transfer motion onto the painted still. It's a better guide than Phase 8's mannequin because it has the character's own shape. Whether Ludo accepts the video as sent hasn't been tried live yet.
- **`output: 'keypoints'`** (PixelLab, humanoid motions): the rig's joints become the poses `animate_from_skeleton` sends PixelLab, with the character's body measured from the rig.

## The Model page

The **Rig** card shows the rig (who rigged it, how many joints, whether it's a humanoid) and plays any of its clips, or any library motion on a humanoid rig, in the direction you choose.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "isn't rigged yet" | `rig_model` first. |
| "can't play on it" | The rig isn't a humanoid's (or its bones weren't recognised): add clips with `model_clip`, or rig again with `type: 'humanoid'`. |
| A frame is cut off | The motion reaches past the canvas: a bigger canvas, or the pivot moved. |
| The character is the wrong size | Frames use the model's fitted scale: run `model_fit_view` on the original model, then render again. |
| A clip moves the wrong joints | Clips play by joint name: one made for an older rig won't fit a new one. Add it again. |
