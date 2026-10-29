# 5. Finishing touches: effects, variants, recolours and collision

These steps run locally, so they're **free and instant**. They're saved on the asset as recipes, not painted into the frames once, and every `normalise_frames` applies them again. Regenerating a walk or moving the pivot keeps the outline, shadow and hit flash. Run them after the asset has been normalised at least once.

## The three ways an effect can apply

| `as` | Result | Typical use |
| --- | --- | --- |
| `bake` | Changes every frame of the asset | An outline and ground shadow on everything |
| `variant` | Adds copies of animations named `<animation>-<name>` (`walk-hit`) | Hit flash, selection highlight, silhouettes |
| `asset` (palette swap only) | A new, separate asset | A red goblin from the green one |

Effects always apply in the same order, whatever order you add them: palette swap, outline, hit flash or silhouette, drop shadow. An outline never goes around the shadow.

## Recipe: the usual finishing set for a character

> Give `**<hero>**` a 1 px dark outline (**<#1a1020>**) and a ground shadow. Add a white hit flash for **<walk and idle>**, and a feet collision box. Re-normalise and show me the sheet.

- **`outline`**: `width` in px, `colour`, and `corners: true` for rounder outlines. `inner: true` recolours the sprite's own edge instead of growing it, which helps when the canvas is tight. **Outer outlines need spare canvas:** QA reports pixels pushed past the edge.
- **`drop_shadow`**: an ellipse on the baseline, as wide as the body (`opacity` defaults to 0.35). It needs a few rows below the baseline; if there's no room, it's raised. In pixel art it's a hard-edged checkerboard, not soft alpha. For UI and icons, use `shape: "offset"` with an `offset` like `{x: 1, y: 1}`.
- **`hit_flash`**: adds `walk-hit`, `idle-hit` and so on. In the game, switch to `walk-hit` for a frame or two, keeping the frame index. Limit `animations` to keep the sheet small. Change `colour` (red for poison) and `strength` (1 is flat colour).
- **`collision_shape`**: see [below](#collision-shapes).

To remove one: "remove the outline from `hero`" (`remove: true`).

## Recipe: silhouettes and highlights

> Add a black silhouette variant to `**<hero>**` for drawing it behind walls, and a yellow outline variant called `**<selected>**` for when it's selected.

- **`silhouette`** adds `<animation>-silhouette`, flat colour. It also suits locked items and "who's that?" reveals. Silhouettes don't get the drop shadow unless you pass `shadow: true`.
- **`outline { as: "variant", name: "selected", colour: "#ffd23f" }`** adds `walk-selected` and so on.

## Recipe: recolours (palette swaps)

> Make a red version of `**<goblin>**` called `**<goblin-red>**`: green skin → **<red>**, keep the shading.

- **`palette_swap`** maps exact colours, from → to. Run `palette_extract` first to list the asset's colours, or let Claude read them off the sheet. **`tolerance`** lets nearby shades follow while keeping their offset, so the shading survives. **`hue`**, **`saturation`** and **`lightness`** shift everything at once.
- **`as: "asset"`** (the default) makes a separate asset with the source's frames and the swap built in. Running the same swap again refreshes it from the source, for example after you change the original's walk.
- **`as: "variant"`** adds `walk-poisoned`-style animations to the same sheet. **`as: "bake"`** recolours this asset in place.
- For pixel art, use exact palette colours so the result stays on the palette.

## Collision shapes

> Give `**<hero>**` a feet collision box. Give `**<barrel>**` a circle with a 1 px inset. Give `**<rock>**` a polygon of at most 6 points.

`collision_shape` measures the normalised frames (before effects, so the shadow doesn't count) over the chosen animations, by default the default animation, and all directions.

| `shape` | Use for |
| --- | --- |
| `feet` | Characters in top-down and three-quarter games, which collide at their feet (the default there). `feet: 0.25` is the share of the height. |
| `box` | Side-view characters and most props |
| `circle` | Round things, or forgiving enemy hitboxes |
| `polygon` | Irregular props (`maxPoints`, default 8) |

- **`inset`** shrinks the shape for forgiving hitboxes.
- **`set`** stores a shape you give by hand.

On export it becomes a fourth content item, `<id>-collision`, relative to the sprite's origin (the feet), and the preview page draws it over every animation. Read it in the game with `ContentManager.get('hero-collision')`.

Next: [Review and export](6-review-export.md).
