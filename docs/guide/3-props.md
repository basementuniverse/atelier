# 3. Props, items and scenes

Props are single-direction assets: furniture, pickups, icons, decorations. Every prop gets its own canvas and baseline, so it stands on the ground in-game the way characters do. This page covers:

- one prop;
- a matching set;
- icons;
- props that face several directions or move;
- cutting props out of a mockup.

## Recipe: one prop

> Using Atelier, create a prop `**<id>**` (**<32×32>**) described as "**<object, material, colours, condition>**". Generate **<4>** variations and pick the best, then normalise and export it.

- **`asset_create`** with `kind: "prop"` and `directions: "1"`, so the only direction is `default`.
- **`generate_variations`**, then **`candidate_select`**, or `human_pick` if you'd rather choose yourself. For a quick single attempt, use **`generate_image`**. Images come back with transparent backgrounds by default, fitted to the canvas and standing on the baseline.
- **`normalise_frames`**, then **`export_asset`**.

## Recipe: a matching set of props

Consistency comes from a shared style guide, shared canvas sizes and a shared palette. Build the set around one anchor prop:

> Using Atelier, I need a set of tavern props: **<barrel, crate, table, stool, mug, candle, broom>**. Use 32×32 canvases for the small ones and 64×48 for the table. Start with the barrel: generate 4 variations and let me pick. Once I've chosen, extract a palette from it and apply it to the style guide, then generate the rest one at a time with the barrel as a style reference, each with 2 variations so you can choose the closest match to the barrel. Normalise, QA and export them all.

Why this order works:

1. **The anchor sets the look.** You choose it yourself, so the set follows your taste rather than the first roll.
2. **The palette and the anchor go to the providers.** `palette_extract { assetId: "barrel", apply: true }` gives PixelLab the colours. With `palette.enforce: "quantise"`, every later frame is snapped to them. `styleReferences: ["art/assets/barrel/frames/stand/default/0001.png"]` shows each provider the barrel itself as the look to match. Once the set is done, you can add the anchor to the style guide's `references` for the rest of the game.
3. **Variations make outliers cheap to skip.** Claude can compare each candidate with the anchor before promoting one.
4. **Group the sizes.** Small pickups, furniture and large set pieces each get one canvas size, so their scale stays believable next to each other.

Then `export_project` exports every asset at once and writes `exports/content.json` with all their content items. Add `onlyApproved: true` to include only approved assets.

**Describing a set:** keep each description in the same form, e.g. "a **<object>** made of **<material>**, **<colour>**, **<one detail>**". Leave the style out, since the style guide adds it.

## Recipe: icons and UI items

> Create a UI asset `**<icon-potion-red>**` (**<32×32>**) "a red health potion in a round glass flask, cork stopper". Generate it, then give it a 1 px dark outline and a small offset shadow, and export.

- `kind: "ui"`, `directions: "1"`.
- An `outline` keeps icons readable on any background. `drop_shadow { shape: "offset", offset: {x: 1, y: 1} }` suits UI, where a ground ellipse would look wrong. See [Finishing touches](5-finishing.md).
- For locked or unknown versions of an icon, use a `silhouette` variant.
- For a family of icons in different colours, use `palette_swap { as: "asset" }` (red potion → blue potion) instead of generating each one.

## Props that face several directions

A cart, a cannon or a door that turns: create it with `directions: "4"` or `"8"`, generate the front view (`generate_image`, `direction: "s"`), then **`generate_rotation`**. Mirroring works as it does for characters.

## Animated props

A flickering torch, a spinning coin or a bubbling cauldron: generate the still, then animate it.

> Animate `**<torch>**` as `**<burn>**`: flames flickering and licking upward, looping.

`animate_from_prompt` animates any still with **Ludo**, even in a pixel game. PixelLab only animates characters. Single-frame frames go in `stand`; the animation gets its own name.

## Recipe: props from a mockup

Paint or generate a whole scene, then cut every object out of it as a separate prop. This needs a Replicate key (SETUP §4d), and costs about $0.03 plus $0.01 per layer.

1. **Make the mockup.** See [Art direction](1-art-direction.md#reference-images-and-mockups-made-elsewhere) for tips: the game's camera angle, objects spread out, even lighting, no text. Save it as e.g. `art/style/refs/tavern.png`.
2. **Split it into layers:**

   > Using Atelier, decompose `art/style/refs/tavern.png` into **<6>** layers as a scene asset `tavern`, and show me the layers.

   `decompose_layers` creates the `tavern` scene asset and uses Replicate's layer model to split the image into full-size transparent layers, usually background, large furniture and small items. Use 4 layers for simple scenes and up to 8 for busy ones.
3. **See what would be cut, without cutting:**

   > Show me which objects `extract_objects` would cut from `tavern` (dry run).

   Pieces close together stay together (a candle and its flame). Specks are dropped. Anything covering most of the image is treated as background and skipped; raise `maxShare` if that was really an object.
4. **Cut them out with names**, in the order the dry run listed them (reading order):

   > Extract them as props named **<bar, stool, stool-2, barrel, mug, candle>**, at scale **<0.5>**.

   Each object becomes a single-direction prop asset, with a canvas of the object plus 2 px of padding, standing on its baseline.
5. **Normalise, QA and export** them as usual. They'll match each other, because they came from one image.

**Options for `extract_objects`:**

| Option | Use it when |
| --- | --- |
| `scale` | The mockup was drawn bigger or smaller than the game (128 px crates for a 32 px game: `0.25`) |
| `mergeDistance` | Separate objects were merged (lower it) or one object was split (raise it) |
| `minArea` | Small real objects were dropped as specks (lower it) |
| `maxShare` / `includeBackground` | You want the floor or wall layer too |
| `sources` | Only some layers: `["layers:2", "layers:3"]` |
| `into: "candidates"` + `targetAssetId` | You want a mockup object as a new look for an *existing* asset (then `candidate_select`) |
| `prefix` | Automatic names (`tavern-obj-01`, …) instead of `names` |

If a layer split puts an object's shadow on its own layer, leave that layer out (`sources`) or add a shadow back with `drop_shadow`.

## Props from images you already have

To use the image **as it is**:

> Import `**<path/to/sword.png>**` as a prop `**<sword>**` (**<32×32>**), remove its background, normalise and export.

`import_frames` brings in the PNG; `remove_background` makes the background transparent with one provider call. Skip that step if the image already has transparency.

To have it **redrawn** in the game's style (a ChatGPT concept for a pixel game, say):

> Generate 4 variations of `**<sword>**` based on `**<art/style/refs/sword-concept.png>**`.

`generate_variations { references: [...] }` sends the concept as the subject, and the style guide's references as the look. This works with PixelLab and OpenAI, not Ludo.

Next: [Tilesets](4-tilesets.md).
