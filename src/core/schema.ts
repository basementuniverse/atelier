import { z } from 'zod';

export const Vec2 = z.object({ x: z.number(), y: z.number() });
export type Vec2 = z.infer<typeof Vec2>;

export const Size = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type Size = z.infer<typeof Size>;

// -----------------------------------------------------------------------------
// atelier.json — project config
// -----------------------------------------------------------------------------

export const ProjectConfig = z.object({
  version: z.literal(1).default(1),
  name: z.string(),
  export: z
    .object({
      /** Output folder, relative to art/ */
      dir: z.string().default('exports'),
      /**
       * Prefix for image URLs written into content JSON, as the game will
       * request them (relative to the page that loads the content list)
       */
      imageUrlPrefix: z.string().default('./art/exports/'),
      /**
       * Names the game registered its content processors under, in
       * ContentManager.initialise({ processors: { ... } })
       */
      processors: z
        .object({
          textureAtlas: z.string().default('textureAtlas'),
          sprite: z.string().default('sprite'),
          tileMap: z.string().default('tileMap'),
        })
        .prefault({}),
    })
    .prefault({}),
  budgets: z
    .object({
      /**
       * Max provider spend per session (one MCP server process), in USD.
       * Paid calls are refused once the session's estimated spend reaches it.
       */
      perSessionUsd: z.number().nonnegative().optional(),
      /**
       * Caps per provider unit, e.g. { "ludo:credits": 200, "pixellab:generations": 40 }.
       * Keys are "<provider>:<unit>"; units are usd, credits, generations.
       */
      perSessionUnits: z.record(z.string(), z.number().nonnegative()).default({}),
      /**
       * USD value of one provider unit, used to estimate spend for units that
       * aren't dollars, e.g. { "ludo:credits": 0.01 }. Unknown rates count as $0
       * against perSessionUsd (perSessionUnits still applies).
       */
      usdPerUnit: z.record(z.string(), z.number().nonnegative()).default({}),
    })
    .prefault({}),
  /** Defaults for new assets */
  defaults: z
    .object({
      /**
       * East-facing directions: 'flip' copies the west-facing ones mirrored
       * (cheaper: they are never generated), 'generate' draws every direction
       * (needed when the design isn't symmetric: something held in one hand,
       * a one-sided cape or scar). asset_set_mirror changes one asset.
       */
      mirror: z.enum(['flip', 'generate']).default('flip'),
    })
    .prefault({}),
  /** Companion web app, served by the MCP process on 127.0.0.1 */
  web: z
    .object({
      enabled: z.boolean().default(true),
      /**
       * First port to try; the next free one up to +20 is used if it's taken.
       * Unset: a stable port per project in 4870–4969, derived from its path.
       */
      port: z.number().int().min(0).max(65535).optional(),
    })
    .prefault({}),
});
export type ProjectConfig = z.infer<typeof ProjectConfig>;

// -----------------------------------------------------------------------------
// style/style-guide.json
// -----------------------------------------------------------------------------

export const RenderStyle = z.enum(['pixel', 'painted', 'prerendered-3d']);
export const Projection = z.enum(['three-quarter', 'side', 'top-down', 'abstract']);

/** PixelLab documents "high detail" for characters; accept the image endpoints' spelling too */
const PixelLabDetail = z.preprocess(
  v => (v === 'highly detailed' ? 'high detail' : v),
  z.enum(['low detail', 'medium detail', 'high detail'])
);

/**
 * PixelLab body proportions for humanoid characters: a preset, or multipliers
 * (0.5–2, 1 = normal), e.g. a dwarf: { legsLength: 0.7, shoulderWidth: 1.3, headSize: 1.1 }
 */
export const PixelLabProportions = z.union([
  z.enum(['default', 'chibi', 'cartoon', 'stylized', 'realistic_male', 'realistic_female', 'heroic']),
  z
    .object({
      headSize: z.number().min(0.5).max(2).optional(),
      armsLength: z.number().min(0.5).max(2).optional(),
      legsLength: z.number().min(0.5).max(2).optional(),
      shoulderWidth: z.number().min(0.5).max(2).optional(),
      hipWidth: z.number().min(0.5).max(2).optional(),
    })
    .strict(),
]);
export type PixelLabProportions = z.infer<typeof PixelLabProportions>;

export const PixelLabStyle = z.object({
  outline: z
    .enum([
      'single color black outline',
      'single color outline',
      'selective outline',
      'lineless',
    ])
    .optional(),
  shading: z
    .enum([
      'flat shading',
      'basic shading',
      'medium shading',
      'detailed shading',
      'highly detailed shading',
    ])
    .optional(),
  detail: PixelLabDetail.optional(),
  view: z.enum(['side', 'low top-down', 'high top-down']).optional(),
  /** Palette image (relative to art/style/) sent as color_image */
  colorImage: z.string().optional(),
  forceColors: z.boolean().optional(),
  /**
   * PixelLab's image_size for characters is the character's own size (it pads
   * the canvas around it), so we ask for this share of the room between the
   * top of the canvas and the baseline (default 0.85) to leave headroom.
   */
  characterFill: z.number().min(0.3).max(1).optional(),
  /** Default body proportions for characters (generate_character can override per asset) */
  proportions: PixelLabProportions.optional(),
  /** Character creation mode: standard (1 generation) or pro (10-25 generations, higher quality) */
  characterMode: z.enum(['standard', 'pro']).optional(),
  /** generate_image endpoint: pixflux (synchronous, cheap) or pro (/generate-image-v2) */
  imageModel: z.enum(['pixflux', 'pro']).default('pixflux'),
});

export const LudoArtStyle = z.enum([
  'Any style', 'Cel-Shaded', 'Inked Painterly', 'Illustration', 'Western Cartoon', 'Anime/Manga', 'Chibi',
  '8-Bit', '16-Bit', '32-Bit', 'Hi-Bit', 'Retro 2D', 'Hand-Painted', 'Digital Painting', 'Comic Book',
  'Block Print', 'Sketch', 'Watercolor', 'Stylized 3D', 'Pixar Style', 'Low Poly', 'Photorealistic 3D',
  'Voxel Art', 'Retro 3D', 'Flat Design', 'Minimalist', 'Silhouette', 'Noir', 'Neon', 'Glitch Art',
  'Claymation', 'Paper Craft', 'Textile',
]);

export const LudoPerspective = z.enum([
  'Any perspective', 'Side-Scroll', 'Isometric', 'High Angle', 'Top-Down', '2.5D', 'First-Person',
  'Third-Person', 'Over-the-Shoulder', 'Free Camera',
]);

export const LudoStyle = z.object({
  /** Defaults by render: pixel → 16-Bit, painted → Hand-Painted, prerendered-3d → Stylized 3D */
  artStyle: LudoArtStyle.optional(),
  /** Defaults by projection: three-quarter → High Angle, top-down → Top-Down, side → Side-Scroll */
  perspective: LudoPerspective.optional(),
  /** Style reference image (relative to art/style/); when set, images use /assets/image/style */
  styleImage: z.string().optional(),
  /** Sprite animation model: forge-pixel suits pixel art, forge is cheapest, hydra is most capable */
  animateModel: z.enum(['hydra', 'hydra-plus', 'forge', 'forge-pixel', 'blitz', 'standard', 'eagle']).optional(),
  /** Seconds of animation per request (the model decides the frame count up to `frames`) */
  animateDuration: z.number().positive().optional(),
});

export const OpenAIStyle = z.object({
  /** Image model for generate_image (needs transparent-background support) */
  model: z.string().default('gpt-image-2.5-flare'),
  /** Image model for edit_image */
  editModel: z.string().default('gpt-image-2.5-sunburst'),
  quality: z.enum(['auto', 'low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  background: z.enum(['transparent', 'opaque', 'auto']).default('transparent'),
});

export const ReplicateStyle = z.object({
  /** Layer decomposition model: an official model ("owner/name") or "owner/name:version" */
  layersModel: z.string().default('qwen/qwen-image-layered'),
  /** Background removal (matting) model, used when remove_background routes to Replicate */
  mattingModel: z.string().default('bria/remove-background'),
  /** qwen-image-layered go_fast: $0.03 a run instead of $0.07, plus $0.01 per layer either way */
  goFast: z.boolean().default(true),
});

export const StyleGuide = z.object({
  name: z.string(),
  render: RenderStyle.default('pixel'),
  projection: Projection.default('three-quarter'),
  promptPrefix: z.string().default(''),
  negative: z.array(z.string()).default([]),
  palette: z
    .object({
      /** One #rrggbb per line, relative to art/style/ */
      file: z.string().optional(),
      enforce: z.enum(['quantise', 'warn', 'off']).default('off'),
    })
    .prefault({}),
  light: z
    .object({
      direction: z.string().default('top-left'),
    })
    .prefault({}),
  /**
   * Working resolution vs. final resolution. Providers draw at
   * canvas × workingScale; normalise_frames downscales by workingScale
   * with this kernel ('nearest' for pixel art, 'lanczos3' for painted).
   */
  resolution: z
    .object({
      workingScale: z.number().positive().default(1),
      downscaleKernel: z.enum(['nearest', 'lanczos3', 'mitchell']).default('nearest'),
    })
    .prefault({}),
  references: z.array(z.string()).default([]),
  providerStyle: z
    .object({
      pixellab: PixelLabStyle.prefault({}),
      ludo: LudoStyle.prefault({}),
      openai: OpenAIStyle.prefault({}),
      replicate: ReplicateStyle.prefault({}),
    })
    .prefault({}),
  notes: z.string().default(''),
});
export type StyleGuide = z.infer<typeof StyleGuide>;

// -----------------------------------------------------------------------------
// assets/<id>/asset.json
// -----------------------------------------------------------------------------

export const SpriteMode = z.enum(['repeat', 'play-once-and-stop', 'play-once-and-reset']);

export const AnimationSpec = z.object({
  frames: z.number().int().positive(),
  fps: z.number().positive().default(10),
  mode: SpriteMode.default('repeat'),
  /** Frame indices (0-based) where a foot is planted — used by walk-cycle QA */
  contacts: z.array(z.number().int().nonnegative()).optional(),
  /** The prompt / template last used to generate it */
  action: z.string().optional(),
  /** Made by normalise_frames from another animation through one of the asset's variants (don't edit its frames) */
  derived: z.object({ from: z.string(), variant: z.string() }).optional(),
});
export type AnimationSpec = z.infer<typeof AnimationSpec>;

// -----------------------------------------------------------------------------
// Effects (deterministic, applied by normalise_frames)
// -----------------------------------------------------------------------------

export const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, '#rrggbb');

export const OutlineEffect = z.object({
  type: z.literal('outline'),
  colour: Hex.default('#000000'),
  /** px */
  width: z.number().int().min(1).max(8).default(1),
  /** include diagonal neighbours (a rounder outline); false gives the classic pixel-art outline without corners */
  corners: z.boolean().default(false),
  /** recolour the sprite's own edge pixels instead of adding pixels around it (never grows the sprite) */
  inner: z.boolean().default(false),
});

export const DropShadowEffect = z.object({
  type: z.literal('drop_shadow'),
  /** ellipse: a ground shadow under the pivot (top-down/side games); offset: the sprite's silhouette, shifted (UI, icons) */
  shape: z.enum(['ellipse', 'offset']).default('ellipse'),
  colour: Hex.default('#000000'),
  opacity: z.number().min(0).max(1).default(0.35),
  /** ellipse size in canvas px (the tool fills these in from the sprite's footprint) */
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  /** ellipse: moves its centre from (pivot.x, baselineY); offset: the shift */
  offset: Vec2.default({ x: 0, y: 0 }),
});

export const HitFlashEffect = z.object({
  type: z.literal('hit_flash'),
  colour: Hex.default('#ffffff'),
  /** 1 = flat colour, 0.5 = halfway */
  strength: z.number().min(0).max(1).default(1),
});

export const SilhouetteEffect = z.object({
  type: z.literal('silhouette'),
  colour: Hex.default('#000000'),
  opacity: z.number().min(0).max(1).default(1),
});

export const PaletteSwapEffect = z.object({
  type: z.literal('palette_swap'),
  /** from → to, e.g. { "#3b5dc9": "#c93b3b" } */
  map: z.record(Hex, Hex).default({}),
  /** colour distance (0–255) within which a pixel counts as a `from` colour; it keeps its offset from it, so shading survives */
  tolerance: z.number().min(0).max(255).default(0),
  /** applied to every visible pixel after the map: hue shift in degrees, saturation × , lightness + (−1…1) */
  hue: z.number().min(-180).max(180).optional(),
  saturation: z.number().min(0).max(4).optional(),
  lightness: z.number().min(-1).max(1).optional(),
});

export const Effect = z.discriminatedUnion('type', [OutlineEffect, DropShadowEffect, HitFlashEffect, SilhouetteEffect, PaletteSwapEffect]);
export type Effect = z.infer<typeof Effect>;
export type EffectType = Effect['type'];

/** Extra animations made from others: animation "walk" + variant "hit" → "walk-hit" */
export const Variant = z.object({
  effect: Effect,
  /** source animations (default: every animation that isn't itself derived) */
  animations: z.array(z.string()).optional(),
  /** give the variant frames the asset's baked drop shadow too (default: yes, except silhouettes) */
  shadow: z.boolean().optional(),
});
export type Variant = z.infer<typeof Variant>;

/** In canvas pixels (export converts to offsets from the pivot) */
export const CollisionShape = z.discriminatedUnion('type', [
  z.object({ type: z.literal('rect'), x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative() }),
  z.object({ type: z.literal('circle'), x: z.number(), y: z.number(), radius: z.number().nonnegative() }),
  z.object({ type: z.literal('polygon'), points: z.array(Vec2).min(3) }),
]);
export type CollisionShape = z.infer<typeof CollisionShape>;

/**
 * 'scene': a mockup or concept image to take apart (decompose_layers, extract_objects), not exported as a sprite.
 * 'tileset': a set of tiles for tile-map; the canvas is one tile, each animation is a tile (see `tileset`).
 */
export const AssetKind = z.enum(['character', 'object', 'prop', 'tile', 'effect', 'ui', 'scene', 'tileset']);

/** tile-map's TileAlignment: where a tile image sits in its cell (bottom for tiles taller than the grid) */
export const TileAlignment = z.enum(['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right']);

export const WangCorners = z.object({ NW: z.string(), NE: z.string(), SW: z.string(), SE: z.string() });
export type WangCorners = z.infer<typeof WangCorners>;

export const TileInfo = z.object({
  /** Wang corner autotiling: the terrain at each corner (names from tileset.terrains) */
  corners: WangCorners.optional(),
  /** custom fields copied onto the tile definition, e.g. { "solid": true } (tile-map's getLayerRectangles tests them) */
  fields: z.record(z.string(), z.unknown()).default({}),
});
export type TileInfo = z.infer<typeof TileInfo>;

export const TilesetInfo = z.object({
  /** Wang corner sets: terrain names, lower first (e.g. ["water", "sand"], plus a third for cliff sets) */
  terrains: z.array(z.string()).optional(),
  alignment: TileAlignment.default('center'),
  /** tile name (an animation of the asset) → its metadata */
  tiles: z.record(z.string(), TileInfo).default({}),
  provider: z.object({ pixellab: z.object({ tilesetId: z.string() }).optional() }).prefault({}),
});
export type TilesetInfo = z.infer<typeof TilesetInfo>;

export const AssetRecord = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/, 'lowercase letters, digits, - and _'),
  kind: AssetKind.default('character'),
  description: z.string(),
  canvas: Size,
  /** Origin for the sprite component; defaults to bottom-centre */
  pivot: Vec2,
  /** Row the feet stand on: the lowest opaque row is placed here */
  baselineY: z.number().int().nonnegative(),
  /** Direction names, in the order rows appear in the sheet */
  directions: z.array(z.string()).min(1),
  defaultDirection: z.string().optional(),
  defaultAnimation: z.string().optional(),
  /** target → source: e.g. { e: 'w' } makes 'e' a horizontal flip of 'w' */
  mirror: z.record(z.string(), z.string()).default({}),
  animations: z.record(z.string(), AnimationSpec).default({}),
  attachmentPoints: z.record(z.string(), Vec2).default({}),
  /** Baked into every normalised frame, in a fixed order: palette swap, outline, flash/silhouette, drop shadow */
  effects: z.array(Effect).default([]),
  /** suffix → variant: normalise_frames writes <animation>-<suffix> for each source animation */
  variants: z.record(z.string().regex(/^[a-z0-9][a-z0-9-_]*$/), Variant).default({}),
  collision: CollisionShape.optional(),
  /** kind 'tileset': its tiles' metadata */
  tileset: TilesetInfo.optional(),
  /** palette_swap copies: the asset this one's raw frames come from */
  derivedFrom: z.object({ assetId: z.string() }).optional(),
  status: z.enum(['draft', 'approved', 'rejected']).default('draft'),
  /** Notes from the last human review */
  reviewNotes: z.string().optional(),
  provider: z
    .object({
      pixellab: z
        .object({
          characterId: z.string().optional(),
          /** our animation name → PixelLab animation_group_id */
          animationGroups: z.record(z.string(), z.string()).optional(),
        })
        .optional(),
    })
    .prefault({}),
  history: z.array(z.string()).default([]),
});
export type AssetRecord = z.infer<typeof AssetRecord>;
