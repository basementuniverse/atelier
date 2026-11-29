# 1. Art direction

Set this up once per game, before you generate anything. It's where the game's look comes from: every prompt Atelier sends starts from the style guide, so a good one gives you consistent art without describing the style in every request.

You'll set up:

- the project;
- a style guide, written from a reference image if you have one;
- a palette;
- reference images and mockups;
- budgets.

## Start the project

> Using Atelier, initialise this project for **\<pixel | painted | prerendered-3d\>** art with a **\<three-quarter | top-down | side\>** view.

Claude runs `project_init`, which creates `art/` with `atelier.json` (settings), `style/style-guide.json` and `assets/`. It's safe to run again. The two choices matter most:

- **`render`** picks the default provider and how frames are scaled:
  - `pixel` uses PixelLab;
  - `painted` and `prerendered-3d` use Ludo, falling back to OpenAI.
- **`projection`** shapes prompts and defaults:
  - `three-quarter` or `top-down` games usually have 8- or 4-direction characters with a feet collision box;
  - `side` games use `left`/`right` and sidescroller tilesets.

Claude also asks about **mirroring** if it isn't obvious from the game. By default, east-facing directions are flipped copies of west-facing ones. That's cheaper, but anything held in one hand swaps hands. See [Characters](2-characters.md#mirroring).

Check the result any time with "show me Atelier's project status" (`project_status`). It lists which provider keys it can see and the web app's URL.

## Write the style guide

These style guide fields shape every generation:

| Field | What it does | Example |
| --- | --- | --- |
| `promptPrefix` | Added to every prompt as "Style: …". **The most important field.** | `"16-bit fantasy, muted earth tones, soft top-left light, chunky readable silhouettes"` |
| `negative` | Added as "Avoid: …" | `["text", "watermark", "background scenery", "drop shadow"]` |
| `references` | **Style reference images** in `art/style/`, sent with every new image to providers that take one (see [below](#style-reference-images)) | `["refs/look.png"]` |
| `palette` | A colour file, and whether to warn about or snap to it | `{ "file": "palette.hex", "enforce": "quantise" }` |
| `resolution.workingScale` | Providers draw at canvas × this, then frames are scaled down | `1` for pixel art; `2`–`4` for painted art, for sharper downscales |
| `providerStyle.pixellab` | PixelLab's own settings: `outline`, `shading`, `detail`, `view`, `proportions`, `characterMode` | `{ "outline": "selective outline", "view": "low top-down" }` |
| `providerStyle.ludo` | Ludo's `artStyle`, `perspective` and **`styleImage`** | `{ "styleImage": "refs/look.png" }` |
| `providerStyle.openai` | Model and quality | `{ "quality": "high" }` |

`light` and `notes` are stored for you and Claude to read. They aren't sent to providers, so if lighting matters, put it in `promptPrefix` too.

The web app's **Direction** section shows the palette and references, and edits `promptPrefix`, `negative`, `notes`, the palette's `enforce` and which references are used. Click a reference image to open it full size, with the asset viewer's zoom and pan. Everything else, provider settings included, goes through Claude.

**Template:**

> Update Atelier's style guide: prompt prefix "**\<era/genre\>, \<palette mood\>, \<lighting\>, \<line/outline style\>, \<level of detail\>**"; avoid **\<things you never want\>**. **\<Provider settings, e.g. "PixelLab: selective outline, basic shading, medium detail, low top-down view".\>**

Tips:

- **Keep the prefix about style, not content.** "Muted earth tones, chunky silhouettes" belongs here; "a knight" goes on the asset.
- **Change it early, not mid-production.** Assets made before a change won't match the ones made after.
- **Test it on one cheap asset first.** Use a prop with `generate_variations`, then adjust the prefix and try again.

### Recipe: a style guide from a reference image

If you have an image of the look you want (concept art, an AI render, a screenshot that shows the *look* you're after), let Atelier measure it and Claude read it:

1. Save it in the game, for example as **`art/style/refs/<name>.png`**. PNG, JPEG and WebP all work, and you can give several images.
2. Ask:

   > Using Atelier, derive a style guide from `art/style/refs/look.png` with a **\<16 | 24 | 32\>**-colour palette, then generate 4 variations of a simple test prop (**\<example\>**) so I can judge the match.

`style_guide_derive` works in two halves, and costs nothing:

| | What | How |
| --- | --- | --- |
| **Measured by Atelier** | The palette; whether the art is pixels or smooth; the size of its pixels; adding the images to `references` | Written to the style guide straight away. Images from elsewhere are copied to `art/style/refs/`. |
| **Read by Claude** | `promptPrefix`, `negative`, `light`, and whether smooth art is painted or pre-rendered 3D | The images come back to Claude, who looks at them and writes these with `style_guide_update`. |

Good to know:

- **`render` and `resolution` only change while no asset has frames.** Frames already drawn depend on them, so later on Atelier tells you what it would change and leaves them alone.
- **Pixel size needs a whole-number scale.** Pixel art scaled up 3× shows a clear grid, and Atelier reports it as about a third of the image's size in art. Art scaled by 2.5× has no grid, so it reads as smooth; Claude can see that it isn't, and can set `render` itself.
- **Words you've already written stay** unless you ask Claude to replace them.
- **Each run replaces the palette of the same name.** Give `name` to keep the old one.
- **Measure without writing** with `dryRun: true`.

From then on the image itself goes with every new image to the providers that can use it. The words, the palette and the image work together.

### Style reference images

Images listed in the style guide's **`references`** (paths relative to `art/style/`) are **style references**: providers are asked to match their look, not their content. `generate_image`, `generate_variations` and `generate_character` send them automatically:

| Provider | What it gets |
| --- | --- |
| PixelLab, stills | The first reference as a style image, copying its outline, shading, detail and colours. Stills then use PixelLab's Pro image model, which may use more generations than the standard one; check the ledger after the first few. |
| PixelLab, characters | Standard mode **can't** take a style image (Claude will say so). With `characterMode: "pro"`, the first reference guides a Pro character (10–25 generations). |
| Ludo | The first reference, through its style endpoint. `providerStyle.ludo.styleImage` overrides it with a Ludo-only image. |
| OpenAI | Every reference, as an input image, with the prompt saying to match its style, not its content |

Rotations, animations and edits work from frames you already have, which already carry the style, so they don't need the references.

- **Keep the list short.** One or two images that show the look clearly work best. PixelLab and Ludo use only the first.
- **Skip them for one call:** "…without the style references" (`styleReferences: []`).
- **Use other images for one call:** for example, the barrel you just approved: `styleReferences: ["art/assets/barrel/frames/stand/default/0001.png"]`.
- **Match another asset:** `styleFrom: '<asset>'` on `generate_character`, `generate_image` and `generate_variations` draws in that asset's style. On PixelLab it's a stronger tool than a style image: a character's every direction follows the style character's ([page 2](2-characters.md#recipe-a-cast-in-one-style-pixellab)), and a still comes back as many candidates at the canvas's size ([page 3](3-props.md#recipe-a-matching-set-of-props)). Elsewhere, the asset's stills become the style references.
- **Remove an image from `references`** if you only want to keep it as inspiration. A file in `art/style/refs/` that isn't listed is never sent.

### Every way an image can guide generation

| You want the provider to… | Do this | Works with |
| --- | --- | --- |
| …match the style in words | Describe it in `promptPrefix`. Claude can write this from the image. | All providers |
| …match the colours | `palette_extract { files: ["art/style/refs/look.png"], apply: true }` | PixelLab (sent as `color_image` or `target_palette`), and all providers through `quantise` |
| …match the look from the image itself | List it in the style guide's `references` | PixelLab stills and pro characters, Ludo, OpenAI |
| …draw a specific subject or design | `references: ["art/style/refs/concept.png"]` on `generate_image`, `generate_variations` or `generate_character` | PixelLab, OpenAI (not Ludo) |
| …turn a concept into an animatable PixelLab character | `generate_character { references: [...] }`. See [Characters](2-characters.md#recipe-from-your-own-concept-art). | PixelLab |
| …follow a reference for one edit | `edit_image { reference: "art/style/refs/x.png" }` | OpenAI, Ludo |
| …match a terrain texture in a tileset | `generate_tileset { lowerReference, upperReference }` | PixelLab |

## Standing notes: what always holds

Some direction holds for every prompt: "outlines are dark brown, never black", "characters look three-quarters to camera", "the staff is always in his right hand". Pin it once as a **standing note** instead of saying it every time:

> Using Atelier, remember that `<wizard>`'s staff is always in his right hand.

Claude calls `direction_note` (free). Or write them yourself: on an asset's **Overview** tab (that asset's own), or in the **Direction** section (the whole game, or ticked kinds of asset only, such as characters).

- **Every prompt for the asset gets them**, after its description: "an old wizard with a staff. Always: dark brown outlines; the staff is always in his right hand. Style: …". The style guide's notes for every asset come first, then those for its kind, then its own.
- **Claude sees them too**, with each task (`task_get`) and in the web app's assistant. Untick **in prompts** for a note that's for Claude only, such as a character's name or why something is the way it is.
- **Keep them short and positive.** Each one goes into every prompt; a long list dilutes the description.
- **Accepted fixes** can become notes: see [page 9](9-tasks.md#recipe-review-the-results).

## Set a palette

A shared palette is the strongest consistency tool, especially for pixel art.

- **Use a palette you already have:** save it as `art/style/palette.hex` (one `#rrggbb` per line), then "set the style guide palette to palette.hex and enforce quantise".
- **Extract one from a reference or a finished asset:** "extract a 24-colour palette from `hero` and apply it" (`palette_extract`). This writes `art/style/palette.hex` and a `palette.png` strip, and points the style guide and PixelLab's `colorImage` at them.
- **Choose how strictly it applies** with `palette.enforce`:
  - `off`: nothing is checked;
  - `warn`: QA flags off-palette colours;
  - `quantise`: every frame is snapped to the palette when normalised. For pixel art, alpha is snapped too.
- **Snap one asset** with `quantise_palette`, which needs no setting.

## Reference images and mockups made elsewhere

An AI image generator, an artist or a sketch are all fine sources, as long as you have the right to use the image. Put the files somewhere inside the game repo; **`art/style/refs/`** is the convention. Atelier reads paths relative to the game's root, except style-guide settings, which are relative to `art/style/`.

What each kind of image needs:

| Image | Extra steps |
| --- | --- |
| **Style reference** (the look) | List it in the style guide's `references` (the recipe above does this). |
| **Mockup** (a scene to cut props out of) | None. `decompose_layers` takes the path and creates a `scene` asset for it. See [Props: from a mockup](3-props.md#recipe-props-from-a-mockup). Needs a Replicate key. |
| **Character concept** (one design to build on) | Pass it as `references` to `generate_character`, or import it as a frame. See [Characters](2-characters.md#recipe-from-your-own-concept-art). |
| **Prop or item concept** | Pass it as `references` to `generate_image` / `generate_variations` (PixelLab, OpenAI), or import it directly. See [Props](3-props.md#props-from-images-you-already-have). |
| **An existing tile sheet** | `import_tileset`. See [Tilesets](4-tilesets.md#recipe-import-a-tile-sheet-you-already-have). |
| **Anything to keep working from** (a mockup you'll point at, a character sheet, a set of props you like) | Make it a reference (`reference_create`, or **New reference** in the web app): then cut parts out of it, draw variations, turnarounds and poses from it, and draw assets from it as `ref:<id>`. See [Reference images](10-references.md). |

**Asking an image model for references that work well:**

- **Use the game's camera:** "three-quarter top-down view", "side view".
- **Ask for a plain, flat background with no text** for anything you'll build a sprite from.
- **For mockups, keep the objects distinct:** clear shapes and even lighting help. Objects can touch or overlap, because `decompose_layers` paints in what's hidden, but you have to [name them](3-props.md#recipe-props-from-a-mockup).
- **Draw at about game scale, or note the scale:** if a mockup's crate is 128 px and the game's is 32 px, you'll pass `scale: 0.25` when extracting.
- **PixelLab's licence forbids** feeding PixelLab output into training another model (a LoRA, a trained Scenario style). Using it as a reference image in a prompt is fine.

## Canvas sizes

Every asset has a fixed canvas in final game pixels, and every frame is fitted to it. Choose by role, and keep sizes consistent within a category:

| Style | Characters | Small props / icons | Tiles |
| --- | --- | --- | --- |
| Pixel art | 32–64 px (64 leaves room for weapons and outlines) | 16–32 px | 16 or 32 px (64 with PixelLab pro) |
| Painted / 3D | 128–256 px | 64–128 px | 64–128 px (single tiles) |

Painted styles are drawn at about 1024 px and shrunk, so small canvases lose their detail. Leave a few pixels of margin if you'll add an outline or shadow.

## Check the budget before the first paid call

> Set Atelier's budget to **$\<3\>** per session, **\<100\>** Ludo credits and **\<30\>** PixelLab generations.

A new project already has caps ([page 7](7-jobs-costs.md#budgets)); this changes them. `project_config_update` writes `budgets` to `art/atelier.json`. A session is one run of the MCP server. Once a cap is reached, paid calls are refused until you raise it or restart. See [Jobs and costs](7-jobs-costs.md).

## Checklist

- [ ] `project_init` with the right `render` and `projection`
- [ ] `promptPrefix` and `negative` written (from a reference image, ideally)
- [ ] Palette set, and `enforce` chosen
- [ ] Style references in `art/style/refs/`, the ones to send listed in `references`
- [ ] Budget set
- [ ] One test prop generated and judged

Next: [Characters](2-characters.md).
