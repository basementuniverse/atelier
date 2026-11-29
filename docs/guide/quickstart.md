# Quick start

This takes you from nothing to one exported asset. Pick a route:

- **[Without an API key](#without-an-api-key):** bring in a sprite sheet you already have, line it up, check it and export it. Free.
- **[With one API key](#with-one-api-key):** generate a prop. It costs a few cents or credits.

## Before you start

1. Install Atelier and create its key file:

   ```bash
   npm install -g @basementuniverse/atelier
   atelier env
   ```

2. In your game's folder, create the `art/` folder and connect Claude Code:

   ```bash
   atelier init --render pixel
   claude mcp add atelier -- atelier mcp
   ```

   Use `--render painted` or `--render prerendered-3d` if that's your style. For Claude Desktop and other clients, see [Setup](../SETUP.md#connect-atelier-to-claude).

3. Start Claude in that folder and check the connection:

   > Show me Atelier's project status.

   You should see `initialised: true`, which API keys Atelier found, and a link to its web app.

## Without an API key

You need a sprite sheet with its frames in a grid, such as a walk cycle. Put it in the game's folder, then ask:

> Using Atelier, create a character `hero` (64×64, one direction). Import `walk.png` as its `walk` animation: a sheet of 8 columns and 1 row. Normalise it, run QA and show me the sheet.

Claude uses four tools:

1. **`asset_create`** makes the asset's record, with a fixed canvas.
2. **`import_frames`** slices the sheet into frames.
3. **`normalise_frames`** puts every frame on the canvas with its feet on the baseline.
4. **`qa_report`** checks foot contacts, the loop, stray pixels and more.

Look at the sheet it shows you: the blue cross is the pivot and the red line is the baseline. Then try the free finishing touches and export it:

> Give `hero` a 1 px dark outline and a ground shadow, then export it and open the preview.

The result is in `art/exports/hero/`. Next: [Finishing touches](5-finishing.md) and [Review and export](6-review-export.md).

## With one API key

Add a key to the file `atelier env` named, and restart Claude. Any of these can draw a prop:

| Provider | Key | Suits |
| --- | --- | --- |
| [PixelLab](../SETUP.md#pixellab) | `PIXELLAB_API_KEY` | Pixel art |
| [Ludo](../SETUP.md#ludo) | `LUDO_API_KEY` | Painted and 3D-looking art, and animation |
| [OpenAI](../SETUP.md#openai) | `OPENAI_API_KEY` | Painted stills and props |

First, describe the game's look. Every prompt starts from this:

> Using Atelier, set the style guide's prompt prefix to "16-bit fantasy, muted earth tones, soft top-left light, chunky readable silhouettes".

Then make something small:

> Create a prop `barrel` (32×32), a weathered oak barrel with iron hoops. Generate 4 variations and let me pick one, then normalise, check and export it.

1. **`generate_variations`** draws four candidates. New projects have spending caps, and Claude can tell you what each call cost.
2. **`human_pick`** gives you a link to the web app (or shows the pictures in the conversation, in clients that can). Choose one.
3. Claude normalises it, checks it and exports it to `art/exports/barrel/`.

If you don't like any of them, change the prompt prefix and try again: it's much cheaper to settle the look on a barrel than on a character with eight directions.

> What did that cost?

## Where to go next

- [Art direction](1-art-direction.md): a style guide from a reference image, palettes, standing notes.
- [Characters](2-characters.md): every direction, and walks.
- [What things cost](7-jobs-costs.md#what-things-cost).
- [The whole guide](README.md).
