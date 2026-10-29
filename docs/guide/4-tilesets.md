# 4. Tilesets

A tileset is an asset of kind `tileset`. Its canvas is one tile, and **each tile is an animation** (usually one frame), so normalising, QA, contact sheets, effects and the web app all work on tiles as they are. On export, it becomes a `tile-map` layer, plus an autotile lookup when the tiles have terrain corners.

This page covers:

- terrain that autotiles;
- cliffs;
- platforms;
- importing a tile sheet you already have;
- single tiles;
- game fields such as `solid`;
- using a tileset in the game.

## Recipe: top-down terrain that autotiles (PixelLab)

> Using Atelier, make a **<16>** px tileset `**<beach>**`: lower terrain "**<shallow ocean water>**", upper terrain "**<sandy beach>**", short names **<water>** and **<sand>**. Normalise it, check the seams and export it.

What you get from **`generate_tileset`** is a **Wang corner set**: 16 tiles, one for every combination of the two terrains at the tile's four corners.

- Tiles that are all one terrain are named after it: `water`, `sand`.
- Mixed tiles are named `<lower>-<upper>-<NW NE SW SE>`, with 0 for lower and 1 for upper. For example, `water-sand-0011` has sand along the bottom.
- Each tile's corners are stored, which is what makes autotiling possible.

Then:

- **`normalise_frames`** scales the tiles without re-centring them, since a tile's edges must stay where they were drawn.
- **`qa_report`** checks seams. Each plain tile must tile with itself, and each pair of tiles that share corners must meet without a visible jump. Regenerate with a new `seed` if many seams fail.
- **`export_asset`** writes the sheet, an atlas, `<id>-tilemap` (the tiles as a layer, with a demo island to look at) and `<id>-autotile`. The preview page draws the demo with the real `tile-map` package.

**Variations:**

| Want | Ask for |
| --- | --- |
| Raised banks | `transitionSize: 0.25`–`0.5` |
| Cliffs | `transitionSize: 1` (25 tiles, three terrains; the cliff face is the third) |
| A drawn border between terrains | `transition: "<wet sand>"` |
| Rounder or square edges | `shapeStyle: "round"` / `"square"` |
| Richer 64 px tiles | `mode: "pro"`. Uses the style guide's view and palette, and costs more. |
| Terrain that looks like an image you have | `lowerReference: "art/style/refs/water.png"`, `upperReference`, `transitionReference`: a texture, a tile you like, or a crop of a mockup |

**More than two terrains:** make one tileset per pair that touch: water/sand, then sand/grass. Use the same wording for the shared terrain ("sandy beach") in both. For a closer match, pass the first set's sand tile as the second set's `lowerReference`. Use its file path, `art/assets/beach/frames/sand/default/0001.png`: a frame reference like `frames:sand/default` would point at the new tileset instead. The sets still aren't chained, so check the two `sand` tiles side by side. Chaining tilesets is on the roadmap.

## Recipe: side-scroller platforms (PixelLab)

In a game with `projection: side`, `generate_tileset` makes platform tiles by default (or pass `sidescroller: true`):

> Make a **<16>** px platform tileset `**<cave-platforms>**` of "**<dark cave stone>**" with a top layer of "**<green moss>**".

`lower` is the platform material and `transition` is the top layer. Tiles are named from the corners PixelLab reports, the same way as Wang tiles; how PixelLab describes sidescroller corners hasn't been checked live yet. Look at the contact sheet and tag the tiles you need (see [Game fields](#game-fields-solid-hazard)).

## Recipe: import a tile sheet you already have

> Import `**<art/style/refs/dungeon-tiles.png>**` as a **<16>** px tileset `**<dungeon>**` (**<1>** px spacing, **<0>** px margin).

`import_tileset` slices the sheet into one tile per non-empty cell, named `t-<row>-<col>`, or by `names` in reading order. It handles gaps between tiles (`spacing`), a border around the sheet (`margin`) and tiles taller than wide (`tileHeight`). Empty cells are skipped unless you pass `keepEmpty`.

Imported tiles have no terrain corners, so there's no autotile lookup. Lay them out with your own level data.

## Recipe: single tiles (any provider)

For painted games (Ludo has no tileset endpoint), or to add a tile to any tileset:

> Generate a `**<moss>**` tile for `**<floor>**`: "**<cracked stone floor with moss in the cracks>**".

This is `generate_image` with the tile's name as `animation`. The prompt automatically asks for a seamless, edge-to-edge tile with an opaque background. For a new tileset, Claude first creates the asset with `asset_create { kind: "tileset", canvas: <tile size>, directions: "1" }`. QA then checks that the tile repeats seamlessly.

## Game fields (solid, hazard…)

Tiles can carry custom fields that are copied onto the tile definitions the game loads. `tile-map`'s `getLayerRectangles` reads them, for example to build collision from solid tiles.

> On `**<dungeon>**`, set `solid: true` on **<t-1-1, t-1-2, t-1-3>** and `hazard: "spikes"` on **<t-4-2>**.

Claude does this with `asset_update`: `{ tileset: { tiles: { "t-1-1": { fields: { solid: true } } } } }`. Re-export afterwards.

## Using a tileset in the game

Register the `tileMap` processor and load the exported content:

```ts
import ContentManager from '@basementuniverse/content-manager';
import { textureAtlasContentProcessor } from '@basementuniverse/texture-atlas';
import { TileMap, tileMapOptionsContentProcessor } from '@basementuniverse/tile-map';

ContentManager.initialise({
  processors: {
    textureAtlas: textureAtlasContentProcessor,
    tileMap: tileMapOptionsContentProcessor,
  },
});
await ContentManager.load([...content, ...beachContent]); // beach.content.json

const options = ContentManager.get('beach-tilemap');
options.layers[0].data = myLevel;          // rows of indexes into layers[0].tiles; -1 = empty
const map = new TileMap(options);
map.draw(ctx, { x: canvas.width, y: canvas.height }, camera.position, 1);
```

To autotile with `beach-autotile`, store your level as the terrain at each **grid corner**: (rows + 1) × (cols + 1) terrain names. Then pick each cell's tile from its four corners, and build `myLevel` before setting it on the layer as above:

```ts
const auto = ContentManager.get('beach-autotile'); // { order: ['NW','NE','SW','SE'], tiles: { 'water|water|sand|sand': [5], … } }
const tileAt = (x: number, y: number) => {
  const key = [corners[y][x], corners[y][x + 1], corners[y + 1][x], corners[y + 1][x + 1]].join('|');
  const choices = auto.tiles[key];
  return choices ? choices[Math.floor(Math.random() * choices.length)] : -1; // cliff sets have several per pattern
};
const myLevel = Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x) => tileAt(x, y)));
```

If your game registers the processor under another name, change `export.processors.tileMap` in `art/atelier.json` and re-export.

Next: [Finishing touches](5-finishing.md).
