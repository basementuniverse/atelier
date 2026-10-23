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
      /** Max provider spend per MCP session, in USD (enforced from Phase 1) */
      perSessionUsd: z.number().nonnegative().optional(),
    })
    .prefault({}),
});
export type ProjectConfig = z.infer<typeof ProjectConfig>;

// -----------------------------------------------------------------------------
// style/style-guide.json
// -----------------------------------------------------------------------------

export const RenderStyle = z.enum(['pixel', 'painted', 'prerendered-3d']);
export const Projection = z.enum(['three-quarter', 'side', 'top-down', 'abstract']);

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
  detail: z.enum(['low detail', 'medium detail', 'highly detailed']).optional(),
  view: z.enum(['side', 'low top-down', 'high top-down']).optional(),
  /** Palette image (relative to art/style/) sent as color_image */
  colorImage: z.string().optional(),
  forceColors: z.boolean().optional(),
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
});
export type AnimationSpec = z.infer<typeof AnimationSpec>;

export const AssetKind = z.enum(['character', 'object', 'prop', 'tile', 'effect', 'ui']);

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
  status: z.enum(['draft', 'approved', 'rejected']).default('draft'),
  provider: z
    .object({
      pixellab: z
        .object({
          characterId: z.string().optional(),
        })
        .optional(),
    })
    .prefault({}),
  history: z.array(z.string()).default([]),
});
export type AssetRecord = z.infer<typeof AssetRecord>;
