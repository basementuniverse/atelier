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
      /**
       * Max provider spend per calendar day (local time), in USD, summed from
       * the ledger, so unlike the per-session caps it holds across restarts.
       */
      perDayUsd: z.number().nonnegative().optional(),
      /** Per-day caps per provider unit, keyed like perSessionUnits */
      perDayUnits: z.record(z.string(), z.number().nonnegative()).default({}),
    })
    .prefault({}),
  /** How models are rendered into frames (Phase 14): the built-in rasteriser, or Blender (render_glb.py's look, real shadows) */
  render: z
    .object({
      engine: z.enum(['builtin', 'blender']).default('builtin'),
      /** Cycles samples per frame */
      samples: z.number().int().positive().default(16),
    })
    .prefault({}),
  /**
   * The assistant (Phase 15): Claude in the web app, on the Anthropic API.
   * Its own spend is in the ledger as provider "anthropic", capped per day
   * here as well as by budgets.
   */
  assistant: z
    .object({
      model: z.string().default('claude-opus-5-5'),
      /** thinking depth and token spend: low | medium | high | xhigh | max */
      effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
      /** most the assistant's own API calls may cost in a day, USD (provider calls it makes count against budgets) */
      perDayUsd: z.number().nonnegative().default(5),
      /** model calls for one message before it stops and says so */
      maxSteps: z.number().int().positive().default(30),
    })
    .prefault({}),
  /**
   * Unattended runs of the queue (Phase 15): `atelier work` and Run the queue
   * now. When to run, and which programs to run, are never set here: this file
   * comes with the game's repo, which may be someone else's (see MACHINE_ONLY).
   */
  work: z
    .object({
      /** the most a run may spend on providers, USD (task_list's budgetUsd) */
      budgetUsd: z.number().positive().default(2),
    })
    .prefault({}),
  /** The task queue (art/tasks/) */
  tasks: z
    .object({
      /** How far Claude goes on its own for tasks that don't say: auto, candidates or plan */
      defaultMode: z.enum(['auto', 'candidates', 'plan']).default('auto'),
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
/**
 * Settings a game's files may not choose, as they'd let a cloned repo run
 * programs or spend money by itself. Ignored in atelier.json, and refused by
 * updateConfig; each says where it's set instead.
 */
export const MACHINE_ONLY: { path: [string, string]; instead: string }[] = [
  { path: ['render', 'blender'], instead: 'set ATELIER_BLENDER in the .env file (or the environment)' },
  { path: ['work', 'claude'], instead: 'set ATELIER_CLAUDE in the .env file (or the environment)' },
  { path: ['work', 'schedule'], instead: "set Run the queue daily at on the web app's Settings page (kept on this machine)" },
];

/** The caps a new project starts with. Units are capped as well as USD, as a unit with no usdPerUnit rate counts as $0. */
export const DEFAULT_BUDGETS = {
  perSessionUsd: 5,
  perSessionUnits: { 'ludo:credits': 100, 'pixellab:generations': 100 },
  perDayUsd: 10,
  perDayUnits: { 'ludo:credits': 200, 'pixellab:generations': 200 },
};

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
  /** Sprite animation model: ignis-pixel suits pixel art, ignis is cheapest, hydra is most capable, griffin-hd the most detailed (forge and forge-pixel are Ludo's legacy names for the cheap ones) */
  animateModel: z.enum(['hydra', 'griffin-hd', 'ignis', 'ignis-pixel', 'hydra-plus', 'forge', 'forge-pixel', 'blitz', 'standard', 'eagle']).optional(),
  /** Seconds of animation per request (the model decides the frame count up to `frames`) */
  animateDuration: z.number().positive().optional(),
  /** generate_rotation { method: 'proxy' } defaults */
  proxy: z
    .object({
      model: z.enum(['prop', 'hero']).optional(),
      /** a Directional Sprites style id (default plain_3d) */
      style: z.string().optional(),
      styleParams: z.record(z.string(), z.unknown()).optional(),
      /** default by projection: three-quarter → low, top-down → high, side → horizon */
      perspective: z.enum(['horizon', 'low', 'isometric', 'high', 'top']).optional(),
    })
    .optional(),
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
  /** qwen-image-layered go_fast: $0.03 a run instead of $0.07, plus $0.01 per layer either way. The layers are the same size. */
  goFast: z.boolean().default(true),
  /** Depth model for normal_map's depth method */
  depthModel: z.string().default('chenxwh/depth-anything-v2:b239ea33cff32bb7abb5db39ffe9a09c14cbc2894331d1ef66fe096eed88ebd4'),
  /** Edit model (Phase 14: a model render redrawn in the style, provider: 'replicate'); takes several images, no mask */
  editModel: z.string().default('qwen/qwen-image-edit-2511'),
});

/** fal.ai (image → 3D, Phase 7): which model generate_model uses by default, and the endpoint behind each name */
export const FalStyle = z.object({
  /** trellis-2 (about $0.30, textured), hunyuan3d ($0.48 textured), sam3d ($0.02, vertex colours, returns its pose) */
  model: z.string().default('trellis-2'),
  /** name → fal endpoint id, to try other models or newer versions without a code change */
  endpoints: z.record(z.string(), z.string()).default({}),
});

/**
 * The game's camera as numbers (SPEC §6.8), shared by 3D renders and skeleton
 * projection. Unset fields keep the old behaviour: the pitch comes from the
 * projection (side 0, three-quarter 30, top-down 50).
 */
export const StyleView = z.object({
  /** degrees the camera looks down from level */
  pitch: z.number().min(0).max(90).optional(),
  /** sprites have no perspective, so orthographic is the default */
  mode: z.enum(['orthographic', 'perspective']).default('orthographic'),
  /** perspective: vertical field of view in degrees */
  fov: z.number().min(1).max(120).default(30),
  /** the direction preset new 3D work defaults to (compass-8, compass-16, yaw-32 …) */
  directions: z.string().optional(),
});
export type StyleView = z.infer<typeof StyleView>;

/**
 * 'scene': a mockup or concept image to take apart (decompose_layers, extract_objects), not exported as a sprite.
 * 'tileset': a set of tiles for tile-map; the canvas is one tile, each animation is a tile (see `tileset`).
 * 'reference': reference images (a cut-out from a mockup, variations, a turnaround or poses), art direction for
 *   other assets (`ref:<id>`), never exported. Its images are the frames of raw/stand/default (see `reference`).
 */
export const AssetKind = z.enum(['character', 'object', 'prop', 'tile', 'effect', 'ui', 'scene', 'tileset', 'reference', 'kit']);
export type AssetKindName = z.infer<typeof AssetKind>;

/** Part of a camera: a kind's or an asset's changes to the default (Phase 11) */
export const ViewPatch = z.object({
  pitch: z.number().min(0).max(90).optional(),
  mode: z.enum(['orthographic', 'perspective']).optional(),
  fov: z.number().min(1).max(120).optional(),
  directions: z.string().optional(),
});
export type ViewPatch = z.infer<typeof ViewPatch>;

/**
 * A camera per kind of asset (Phase 11): one game can draw its characters
 * nearly level and its vehicles from well above. `default` is the old
 * `style.view`; `byKind` changes it for every asset of a kind, and an asset's
 * own `view` changes it again.
 */
export const StyleViews = z.object({
  default: StyleView.prefault({}),
  byKind: z.partialRecord(AssetKind, ViewPatch).default({}),
});
export type StyleViews = z.infer<typeof StyleViews>;

/** An old `style.view` reads as `views.default`; a patch's `view` (style_guide_update { view }) is merged into it */
function liftView(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('view' in raw)) return raw;
  const { view, ...rest } = raw as Record<string, unknown>;
  if (!view || typeof view !== 'object') return rest;
  const views = (rest.views && typeof rest.views === 'object' ? rest.views : {}) as Record<string, unknown>;
  const current = (views.default && typeof views.default === 'object' ? views.default : {}) as Record<string, unknown>;
  return { ...rest, views: { ...views, default: { ...current, ...view } } };
}

/**
 * A standing direction note (Phase 16): something true of the whole game, of
 * one kind of asset or of one asset ("the staff is always in his right hand"),
 * added to every prompt for it and shown to Claude with each task.
 */
export const DirectionNote = z.object({
  id: z.string().regex(/^note_[a-z0-9]+$/),
  text: z.string().min(1).max(500),
  /** false: shown to Claude, but kept out of providers' prompts */
  prompt: z.boolean().default(true),
  /** a style guide note for these kinds of asset only (default: every asset) */
  kinds: z.array(AssetKind).optional(),
  /** kept from an accepted task's fix */
  task: z.string().optional(),
  by: z.enum(['you', 'claude']).default('you'),
  at: z.string(),
});
export type DirectionNote = z.infer<typeof DirectionNote>;

const StyleGuideObject = z.object({
  name: z.string(),
  render: RenderStyle.default('pixel'),
  projection: Projection.default('three-quarter'),
  views: StyleViews.prefault({}),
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
      fal: FalStyle.prefault({}),
    })
    .prefault({}),
  notes: z.string().default(''),
  /** standing direction notes for every asset, or for some kinds (Phase 16) */
  directionNotes: z.array(DirectionNote).default([]),
});
export const StyleGuide = z.preprocess(liftView, StyleGuideObject);
export type StyleGuide = z.infer<typeof StyleGuideObject>;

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
  derived: z.object({ from: z.string(), variant: z.string(), /** the source's frames it holds (1-based), when the variant keeps only some (Phase 19) */ frames: z.array(z.number().int().positive()).optional() }).optional(),
  /** a held item's layer (Phase 19): drawn over animation `of`, frame for frame, with the parts the body hides already taken out */
  layer: z.object({ of: z.string(), item: z.string() }).optional(),
  /** Drawn by animate_from_skeleton: the motion it followed, and the px of transparent margin added around raw frames for it */
  skeleton: z.object({ id: z.string(), animation: z.string(), pad: z.number().int().nonnegative().default(0) }).optional(),
  /** Drawn by animate_from_skeleton from a 3D motion (Phase 8): its id in art/motions/, and the margin, as for skeleton */
  motion: z.object({ id: z.string(), pad: z.number().int().nonnegative().default(0) }).optional(),
  /**
   * Directions rendered from the asset's 3D model (generate_rotation { method: 'model' }): their raw frames
   * are placed by the render (one scale, the model's ground point on the pivot), so normalising only scales them
   */
  rendered: z
    .object({
      directions: z.array(z.string()).default([]),
      output: z.enum(['direct', 'pixel', 'redraw']),
      /** canvas px per model unit */
      scale: z.number().positive(),
      /** the model file it came from (the rigged one, for animate_from_model) */
      model: z.string(),
      /** animate_from_model (Phase 9): the library motion or the model's clip it played */
      motion: z.string().optional(),
      clip: z.string().optional(),
      /** a single frame posed this far through the motion or clip (0–1); a rig still with neither is its rest pose */
      at: z.number().min(0).max(1).optional(),
      /** rendered from the rigged model rather than the static one */
      rig: z.boolean().optional(),
    })
    .optional(),
  /**
   * Per-frame attachment points (attachment_keyframes): direction → point → keyframes (0-based frame,
   * canvas px), each held until the next, exported as sprite's attachmentPointKeyframes. Flipped
   * directions and variants use their source's.
   */
  attachments: z
    .record(z.string(), z.record(z.string(), z.array(z.object({ frame: z.number().int().nonnegative(), x: z.number(), y: z.number() }))))
    .optional(),
});
export type AnimationSpec = z.infer<typeof AnimationSpec>;

// -----------------------------------------------------------------------------
// Effects (deterministic, applied by normalise_frames)
// -----------------------------------------------------------------------------

export const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, '#rrggbb');

/** Turned off in the web app's Finishing tab (Phase 12): kept on the record, not applied by normalise_frames */
const off = { off: z.boolean().optional() };

export const OutlineEffect = z.object({
  type: z.literal('outline'),
  ...off,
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
  ...off,
  /** ellipse: a ground shadow under the pivot (top-down/side games); offset: the sprite's silhouette, shifted (UI, icons); model: the 3D model's own shadow on the ground, rendered with its frames (Phase 14) */
  shape: z.enum(['ellipse', 'offset', 'model']).default('ellipse'),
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
  ...off,
  colour: Hex.default('#ffffff'),
  /** 1 = flat colour, 0.5 = halfway */
  strength: z.number().min(0).max(1).default(1),
});

export const SilhouetteEffect = z.object({
  type: z.literal('silhouette'),
  ...off,
  colour: Hex.default('#000000'),
  opacity: z.number().min(0).max(1).default(1),
});

export const PaletteSwapEffect = z.object({
  type: z.literal('palette_swap'),
  ...off,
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
  ...off,
  /** source animations (default: every animation that isn't itself derived) */
  animations: z.array(z.string()).optional(),
  /** give the variant frames the asset's baked drop shadow too (default: yes, except silhouettes) */
  shadow: z.boolean().optional(),
  /**
   * Phase 19: only these frames of each source (1-based), so the sheet holds just the frames a game flashes on;
   * one list for every animation, or a list per animation (those not named keep every frame)
   */
  frames: z.union([z.array(z.number().int().positive()).min(1), z.record(z.string(), z.array(z.number().int().positive()).min(1))]).optional(),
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
 * Collision for one animation (Phase 19): an attack's reach, or a body that
 * turns with the sprite. `shape` stands for every direction, `directions`
 * one each (flipped directions included, mirrored about the pivot); `frames`
 * (1-based) are the frames it applies on, default all of them.
 */
export const AnimationCollision = z.object({
  shape: CollisionShape.optional(),
  directions: z.record(z.string(), CollisionShape).optional(),
  frames: z.array(z.number().int().positive()).optional(),
});
export type AnimationCollision = z.infer<typeof AnimationCollision>;

// -----------------------------------------------------------------------------
// Skeletons (art/skeletons/<id>.json) and rigs (how one fits an asset)
// -----------------------------------------------------------------------------

export const EASINGS = [
  'linear',
  'ease-in-quad',
  'ease-out-quad',
  'ease-in-out-quad',
  'ease-in-cubic',
  'ease-out-cubic',
  'ease-in-out-cubic',
  'ease-in-sine',
  'ease-out-sine',
  'ease-in-out-sine',
] as const;
/** The names `@basementuniverse/animation` gives these functions, so a track is valid AnimationOptions as it stands */
export const Easing = z.enum(EASINGS);
export type Easing = z.infer<typeof Easing>;

export const Bone = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9_]*$/, 'lowercase letters, digits and _'),
  parent: z.string().nullable().default(null),
  /**
   * Degrees relative to the parent, in the side view of a character facing +x:
   * 0 continues the parent, and a bone on the root points down at 90 (y is down).
   */
  angle: z.number().default(0),
  /** Only the skeleton's own proportions: a rig uses the character's lengths */
  length: z.number().nonnegative().default(0),
});
export type Bone = z.infer<typeof Bone>;

/** An AnimationOptions<number> from @basementuniverse/animation, reduced to what isn't callbacks */
export const BoneTrack = z.object({
  stops: z.array(z.object({ progress: z.number().min(0).max(1), value: z.number() })).min(1),
  interpolationFunction: Easing.optional(),
});
export type BoneTrack = z.infer<typeof BoneTrack>;

export const SkeletonAnimation = z.object({
  /** seconds */
  duration: z.number().positive(),
  frames: z.number().int().min(2).default(8),
  mode: SpriteMode.default('repeat'),
  /** Frame indices (0-based) where a foot is planted; copied to the asset's animation for walk QA */
  contacts: z.array(z.number().int().nonnegative()).optional(),
  /** Keep the lowest foot on the ground: the hips follow from the legs, whatever the character's proportions */
  groundLock: z.boolean().default(true),
  /** bone name → angle in degrees, plus `root.x` / `root.y` in leg lengths (y down) */
  tracks: z.record(z.string(), BoneTrack).default({}),
});
export type SkeletonAnimation = z.infer<typeof SkeletonAnimation>;

export const ROOT_TRACKS = ['root.x', 'root.y'];

export const Skeleton = z
  .object({
    version: z.literal(1).default(1),
    id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/, 'lowercase letters, digits, - and _'),
    /** parents before children */
    bones: z.array(Bone).min(1),
    /** bones that end in a foot, for the ground lock */
    feet: z.array(z.string()).default([]),
    /** name → bone angles */
    poses: z.record(z.string(), z.record(z.string(), z.number())).default({}),
    animations: z.record(z.string(), SkeletonAnimation).default({}),
    /** provider → provider joint label → "<bone>@start" or "<bone>@end" */
    keypointMap: z.record(z.string(), z.record(z.string(), z.string().regex(/^[a-z0-9_]+@(start|end)$/))).default({}),
    /**
     * Phase 18: a body that isn't PixelLab's 18 humanoid joints. Its keypointMap labels go to
     * PixelLab as a custom rig (their parents from the bones), with an animal's depth (template).
     */
    body: z.enum(['humanoid', 'quadruped']).optional(),
    template: z.enum(['mannequin', 'bear', 'cat', 'dog', 'horse', 'lion']).optional(),
  })
  .superRefine((s, ctx) => {
    const seen = new Set<string>();
    for (const b of s.bones) {
      if (b.parent !== null && !seen.has(b.parent)) ctx.addIssue({ code: 'custom', message: `Bone ${b.name}: parent "${b.parent}" must come before it` });
      seen.add(b.name);
    }
    const known = (key: string, where: string) => {
      if (!seen.has(key)) ctx.addIssue({ code: 'custom', message: `${where}: no bone "${key}"` });
    };
    s.feet.forEach(f => known(f, 'feet'));
    for (const [name, pose] of Object.entries(s.poses)) Object.keys(pose).forEach(k => known(k, `Pose ${name}`));
    for (const [name, a] of Object.entries(s.animations)) {
      Object.keys(a.tracks).filter(k => !ROOT_TRACKS.includes(k)).forEach(k => known(k, `Animation ${name}`));
    }
    for (const map of Object.values(s.keypointMap)) Object.values(map).forEach(v => known(v.split('@')[0], 'keypointMap'));
  });
export type Skeleton = z.infer<typeof Skeleton>;

export const RigJoint = z.object({
  x: z.number(),
  y: z.number(),
  /** the provider's draw order */
  z: z.number().int().optional(),
});
export type RigJoint = z.infer<typeof RigJoint>;

/** Where a character's joints are in one direction's still: the pose it is drawn in */
export const RestPose = z.object({
  /** the still is raw/<animation>/<direction>/0001.png */
  animation: z.string(),
  /** that frame's size: joints are in its pixels, not the canvas's (PixelLab draws past the canvas) */
  size: Size,
  /** provider joint label → position */
  joints: z.record(z.string(), RigJoint),
  source: z.enum(['estimate', 'fit', 'human']),
});
export type RestPose = z.infer<typeof RestPose>;

const V3 = z.tuple([z.number(), z.number(), z.number()]);

/**
 * A character's body in 3D (Phase 8, SPEC §6.8): where each VRM humanoid bone
 * starts relative to its parent in a T-pose facing +Z, in the pixels of its
 * rest stills, so 3D motions move this body and not a template's.
 */
export const Body = z.object({
  source: z.enum(['rest', 'sam3d', 'model', 'default']),
  /** the hips' height above the ground, px */
  hipHeight: z.number().positive(),
  offsets: z.record(z.string(), V3),
  /** where end bones (head, hands, toes) end */
  tips: z.record(z.string(), V3).default({}),
  /** what it was measured from */
  from: z.array(z.string()).default([]),
});
export type Body = z.infer<typeof Body>;

export const Rig = z.object({
  /** the skeleton in art/skeletons/ this character uses */
  skeleton: z.string().optional(),
  /** direction → rest pose (mirrored directions have none: they are flips) */
  rest: z.record(z.string(), RestPose).default({}),
  /** its body in 3D, for 3D motions (body_estimate; measured from the rest poses when unset) */
  body: Body.optional(),
});
export type Rig = z.infer<typeof Rig>;

/** How export_cutout cuts this character up; export_asset repeats it */
export const CutoutConfig = z.object({
  /** the skeleton's animations to bake (default: all of them) */
  animations: z.array(z.string()).optional(),
  /** default: every direction with a rest pose, and the flips of those */
  directions: z.array(z.string()).optional(),
  /** px of neighbouring pixels each part keeps around its joints, so a bent limb leaves no gap */
  overlap: z.number().int().nonnegative().optional(),
  /** stops per frame of the motion */
  samples: z.number().int().min(1).max(8).default(2),
  /** Phase 19: named points on bones (a hand, a muzzle), baked as tracks the game reads with getAttachmentPoint */
  points: z.array(z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/), bone: z.string(), along: z.number().min(-1).max(2).default(1) })).optional(),
  /**
   * Phase 19: items held on a bone (a sword in the hand), each one more part: `image` is an asset (its still in
   * the same direction), a frame reference or a PNG; `grip` the point in it that's held (default its bottom
   * middle); drawn just in front of the bone's part, or `behind` it
   */
  held: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/),
        bone: z.string(),
        along: z.number().min(-1).max(2).default(1),
        image: z.string(),
        grip: Vec2.optional(),
        behind: z.boolean().optional(),
      })
    )
    .optional(),
  /** Phase 19: each part's normal map, cut from the still's (default: when the asset has normal maps) */
  normals: z.boolean().optional(),
});
export type CutoutConfig = z.infer<typeof CutoutConfig>;

/** How normal_map builds this asset's normals/ (image/normals.ts has the defaults) */
export const NormalMapConfig = z.object({
  method: z.enum(['bevel', 'depth', 'model']).optional(),
  strength: z.number().positive().optional(),
  bevel: z.number().positive().optional(),
  detail: z.number().min(0).max(1).optional(),
  relief: z.number().positive().optional(),
  flipY: z.boolean().optional(),
});
export type NormalMapConfig = z.infer<typeof NormalMapConfig>;

/** How pixelate turns this asset's normalised frames into pixel art (core/pixelate.ts) */
export const PixelateConfig = z.object({
  /** cell size in canvas px */
  pixelSize: z.number().int().positive(),
  /** size of the asset's own palette, when the style guide has none */
  colours: z.number().int().min(2).max(256).optional(),
  /** that palette, kept so frames made later match */
  palette: z.array(Hex).optional(),
});
export type PixelateConfig = z.infer<typeof PixelateConfig>;


/** A box in an image's pixels */
export const Rect = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() });

/** kind 'reference': what its images are and where they came from */
export const ReferenceInfo = z.object({
  /** one per image (frame), in order: "front", "oak", "variation-2"; empty for none */
  labels: z.array(z.string()).default([]),
  /** how it was made */
  made: z.enum(['import', 'extract', 'generate']).optional(),
  /** generate: what was asked for */
  mode: z.enum(['variations', 'turnaround', 'poses', 'custom', 'model-sheet']).optional(),
  /** the image it was cut from or drawn from */
  from: z
    .object({
      /** ref: specs, asset ids or project-relative paths */
      sources: z.array(z.string()).default([]),
      /** extract: the boxes cut out, in the source image's pixels */
      regions: z.array(Rect.extend({ label: z.string().optional() })).optional(),
      /** extract: a mask limited what was kept */
      masked: z.boolean().optional(),
      /** extract: the task whose marks said where */
      task: z.string().optional(),
    })
    .optional(),
});
export type ReferenceInfo = z.infer<typeof ReferenceInfo>;

/** tile-map's TileAlignment: where a tile image sits in its cell (bottom for tiles taller than the grid) */
export const TileAlignment = z.enum(['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right']);

export const WangCorners = z.object({ NW: z.string(), NE: z.string(), SW: z.string(), SE: z.string() });
export type WangCorners = z.infer<typeof WangCorners>;

export const TileInfo = z.object({
  /** Wang corner autotiling: the terrain at each corner (names from tileset.terrains) */
  corners: WangCorners.optional(),
  /** custom fields copied onto the tile definition, e.g. { "solid": true } (tile-map's getLayerRectangles tests them) */
  fields: z.record(z.string(), z.unknown()).default({}),
  /**
   * How a connectable tile joins its neighbours (PixelLab tiles pro, Phase 17):
   * edge masks (bit 0 N, 1 E, 2 S, 3 W; hex: six edges anticlockwise) for roads
   * and coastlines, corner masks (NW<<3 | NE<<2 | SW<<1 | SE) for terrain sets
   */
  mask: z.object({ rule: z.enum(['edge', 'corner', 'outline']), arity: z.union([z.literal(4), z.literal(6)]), bits: z.number().int().nonnegative() }).optional(),
  /** rendered from a model (tile_from_model, Phase 17): the asset and the turn */
  model: z.object({ asset: z.string(), yaw: z.number() }).optional(),
});
export type TileInfo = z.infer<typeof TileInfo>;

export const TilesetInfo = z.object({
  /** Wang corner sets: terrain names, lower first (e.g. ["water", "sand"], plus a third for cliff sets) */
  terrains: z.array(z.string()).optional(),
  alignment: TileAlignment.default('center'),
  /** tile name (an animation of the asset) → its metadata */
  tiles: z.record(z.string(), TileInfo).default({}),
  /** the tiles' shape (Phase 17): square (the default), hexes, octagons or oblique squares; tile-map draws square grids only */
  shape: z.enum(['square', 'hex', 'hex_pointy', 'octagon', 'oblique']).optional(),
  provider: z
    .object({
      pixellab: z
        .object({
          tilesetId: z.string().optional(),
          /** /create-tiles-pro's id */
          tilesProId: z.string().optional(),
          /** terrain name → PixelLab's base tile id, for chaining a set onto it (lower_base_tile_id) */
          terrainIds: z.record(z.string(), z.string()).optional(),
        })
        .optional(),
    })
    .prefault({}),
  /** chained onto another set (Phase 17): its asset and the terrain they share */
  chain: z.object({ from: z.string(), terrain: z.string() }).optional(),
});
export type TilesetInfo = z.infer<typeof TilesetInfo>;

/** A 3D stand-in for the character, built by generate_rotation { method: 'proxy' } (Ludo Directional Sprites) */
export const ProxyModel = z.object({
  /** sha256 of the image it was built from, so a changed still builds a new one */
  sourceHash: z.string(),
  /** the character redrawn as a 3D render, when that step ran: the file in sources/, and the URL it came back on */
  image: z.object({ file: z.string(), url: z.string().optional() }).optional(),
  /** the GLB in sources/, and the URL it came back on */
  model: z
    .object({
      file: z.string(),
      url: z.string().optional(),
      generator: z.enum(['prop', 'hero']),
      redrawn: z.boolean(),
      /** hash of the back image it was built with */
      back: z.string().optional(),
      /** degrees clockwise the model is turned from facing the viewer, measured from free previews */
      yaw: z.number().optional(),
    })
    .optional(),
});
export type ProxyModel = z.infer<typeof ProxyModel>;

/** A box, cylinder or sphere on the Model page's box editor, in model units (+Y up, front +Z, ground y = 0) */
export const ModelPrimitive = z.object({
  type: z.enum(['box', 'cylinder', 'sphere']),
  /** centre */
  position: z.tuple([z.number(), z.number(), z.number()]),
  /** box: width, height, depth; cylinder: diameter x, height, diameter z; sphere: diameters */
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]),
  /** degrees about x, y and z, applied in that order */
  rotation: z.tuple([z.number(), z.number(), z.number()]).default([0, 0, 0]),
  /** colour where the source image doesn't reach */
  colour: Hex.optional(),
  name: z.string().optional(),
});
export type ModelPrimitive = z.infer<typeof ModelPrimitive>;

/** The view a model was fitted at: where the source image's camera was (model_fit_view) */
export const ModelFit = z.object({
  direction: z.string(),
  pitch: z.number(),
  /** degrees the source is turned beyond its direction's yaw (with front.yaw already applied) */
  yaw: z.number(),
  /** canvas px per model unit */
  scale: z.number().positive(),
  /** canvas px from the pivot to where the model's ground point lands in the source */
  offset: z.tuple([z.number(), z.number()]),
  /** silhouette overlap reached, 0–1 */
  iou: z.number(),
  /** the raw frame it was fitted to */
  frame: z.string().optional(),
  source: z.enum(['fit', 'human']).default('fit'),
});
export type ModelFit = z.infer<typeof ModelFit>;

/**
 * A 3D stand-in for the asset (SPEC §6.8 "Models"): a GLB in models/, +Y up,
 * its front turned to +Z by front.yaw, set on the ground under the pivot when
 * it is loaded (the lowest point at y = 0, the footprint centred).
 */
/**
 * An item the rigged model holds (Phase 19): another asset's model on one of
 * its bones, placed once at rest and carried by the bone from there.
 */
export const HeldModel = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/),
  /** the asset whose model is held */
  from: z.string(),
  /** a VRM bone of a humanoid rig (rightHand), or a joint's own name */
  bone: z.string().default('rightHand'),
  /** the point held, in the item's units from its ground point (the bottom middle of its box) */
  grip: V3.default([0, 0, 0]),
  /** degrees about x, then y, then z, at rest, in the rig's frame (+Y up, facing +Z) */
  rotation: V3.default([0, 0, 0]),
  /** rig units from the bone at rest */
  offset: V3.default([0, 0, 0]),
  /** its longest side, as a share of the character's height */
  length: z.number().positive().default(0.4),
});
export type HeldModel = z.infer<typeof HeldModel>;

export const ModelRecord = z.object({
  /** relative to the asset folder: models/<genId>.glb */
  file: z.string(),
  /** items it holds (Phase 19): animate_from_model renders each as a layer of its own, <animation>-<name> */
  held: z.array(HeldModel).optional(),
  /** "<provider>:<model>", e.g. fal:trellis-2, ludo:prop, primitives */
  source: z.string(),
  /** sha256 of the image it was made from */
  fromHash: z.string().optional(),
  /** the generation that made it */
  genId: z.string().optional(),
  /** degrees the model is turned so its front faces s; source 'human' is a front set by hand ('manual' is read as 'human') */
  front: z.object({ yaw: z.number().default(0), source: z.preprocess(v => (v === 'manual' ? 'human' : v), z.enum(['default', 'fit', 'human'])).default('default') }).prefault({}),
  fit: ModelFit.optional(),
  /** texture colours raised to `gamma` when rendering (below 1 lifts a texture baked darker than its still): measured by model_fit_view, or set by hand */
  colour: z.object({ gamma: z.number().min(0.2).max(3), source: z.enum(['fit', 'human']).default('fit') }).optional(),
  /** built from these on the Model page; the GLB is rebuilt from them */
  primitives: z
    .object({
      shapes: z.array(ModelPrimitive).min(1),
      /** the frame projected onto them as their texture, and the view it was seen at */
      texture: z.object({ frame: z.string(), pitch: z.number(), yaw: z.number(), scale: z.number().positive(), offset: z.tuple([z.number(), z.number()]) }).optional(),
    })
    .optional(),
  /** what the provider said about the object's pose (SAM 3D: rotation, translation, scale, camera pose) */
  pose: z.record(z.string(), z.unknown()).optional(),
  /** the generate_model { candidates } round it was made in (Phase 14) */
  tournament: z.string().optional(),
  /** how well it matches every drawn still (Phase 14, scoreModel) */
  score: z
    .object({
      at: z.string(),
      /** mean silhouette IoU over the stills, each fitted near its audited angle */
      iou: z.number(),
      /** mean colour distance (0 same, 1 far) */
      colour: z.number(),
      flat: z.object({ whole: z.number(), head: z.number() }),
      /** colour distance at the back still alone: what the generator invented behind */
      back: z.number().optional(),
      total: z.number(),
      stills: z.array(z.object({ key: z.string(), yaw: z.number(), pitch: z.number(), iou: z.number(), colour: z.number() })).default([]),
    })
    .optional(),
  /** the model rigged (Phase 9): a GLB with a skeleton and skin weights, and the clips made for it */
  rig: z
    .object({
      /** relative to the asset folder: models/rig-<genId>.glb */
      file: z.string(),
      /** "<provider>:<rig>", e.g. ludo:humanoid_template, fal:meshy */
      source: z.string(),
      type: z.enum(['humanoid', 'quadruped', 'other']),
      genId: z.string().optional(),
      /** every VRM humanoid bone was found, so library motions play on it */
      humanoid: z.boolean().default(false),
      /** VRM bone → the rig's joint node name */
      bones: z.record(z.string(), z.string()).default({}),
      joints: z.number().int().nonnegative().default(0),
      /**
       * degrees the rigged mesh is turned so its front faces s. Riggers hand
       * back their own mesh, often already turned (Ludo's faces +Z), so this
       * is the rig's own, not model.front: measured against the model at its
       * front ('measured', with the model's front it was measured against),
       * or set by hand ('human'). Left out, it's measured when first needed.
       */
      front: z
        .object({ yaw: z.number(), source: z.preprocess(v => (v === 'manual' ? 'human' : v), z.enum(['measured', 'human'])).default('measured'), against: z.number().optional() })
        .optional(),
      /** animation-only GLBs made for this rig (Ludo's presets and prompted motions), played by joint name */
      clips: z
        .array(
          z.object({
            name: z.string(),
            /** models/clips/<genId>-<n>.glb */
            file: z.string(),
            preset: z.string().optional(),
            prompt: z.string().optional(),
            frames: z.number().int().positive(),
            fps: z.number().positive(),
            loop: z.boolean().default(false),
            genId: z.string().optional(),
          })
        )
        .default([]),
    })
    .optional(),
});
export type ModelRecord = z.infer<typeof ModelRecord>;


// -----------------------------------------------------------------------------
// Character kits (Phase 13): bodies, a head, slots and parts
// -----------------------------------------------------------------------------

/** A z per direction: `default`, then any direction it differs in. Higher is drawn later; the body (with its head) is 0 */
export const KitZ = z.record(z.string(), z.number()).refine(z => 'default' in z, 'z needs a default');
export type KitZ = z.infer<typeof KitZ>;

/** An HSV band (hue in degrees, saturation and value 0–1): the pixels a tint layer takes */
export const TintBand = z.object({
  hue: z.tuple([z.number(), z.number()]),
  saturation: z.tuple([z.number(), z.number()]).default([0, 1]),
  value: z.tuple([z.number(), z.number()]).default([0, 1]),
});
export type TintBand = z.infer<typeof TintBand>;

export const KitSlot = z.object({
  /** the directions its parts are drawn in ('all', or a list): the rest have none */
  directions: z.union([z.literal('all'), z.array(z.string())]).default('all'),
  z: KitZ.default({ default: 1 }),
  /** folder(s) under art/style/ with one mask per direction (<dir>.png, the head's size, white = where its parts may be) */
  mask: z.union([z.string(), z.array(z.string())]).optional(),
  /** the tint keys (in `tints`) its parts' pixels are split into */
  tint: z.union([z.string(), z.array(z.string())]).optional(),
  /** slots whose pixels this one's parts remove above their lowest row (a hat over hair) */
  clips: z.array(z.string()).optional(),
  /** a slot that follows a joint of the rig instead of the head (a held item): a VRM bone name */
  joint: z.string().optional(),
  /** how often a random villager has a part in it (default 0.6) */
  chance: z.number().min(0).max(1).optional(),
});
export type KitSlot = z.infer<typeof KitSlot>;

export const KitPart = z.object({
  slot: z.string(),
  /** the asset holding it painted over the head (head-parts), and its animation */
  asset: z.string(),
  animation: z.string(),
  /** overrides the slot's z per direction */
  z: z.record(z.string(), z.number()).optional(),
  /** direction → another part to take that view from (people.py's BORROWED) */
  borrow: z.record(z.string(), z.string()).optional(),
  /** directions it isn't drawn in (people.py's SKIPPED) */
  skip: z.array(z.string()).optional(),
  /** for a borrowed view: keep only the lowest share of it (0–1), as the balding fringe takes the neat cut's lowest part */
  lowest: z.number().min(0).max(1).optional(),
  /** moves it from where it was painted, in the head's px (x mirrored in flipped directions) */
  offset: Vec2.optional(),
});
export type KitPart = z.infer<typeof KitPart>;

/** Where the head is in one body frame: the neck point (canvas px), its size against the stand's, and its tilt (degrees) */
export const KitAnchor = z.object({
  x: z.number(),
  y: z.number(),
  scale: z.number(),
  rotation: z.number().default(0),
  /** how well the head matched (lower is better) */
  cost: z.number().optional(),
  /** how it was found: from the rig and refined, or by searching the frame */
  how: z.enum(['stand', 'rig', 'search']).optional(),
});
export type KitAnchor = z.infer<typeof KitAnchor>;

export const KitRecord = z.object({
  bodies: z.array(z.string()).min(1),
  head: z.object({
    /** the bare head every part is painted over (raw/stand/<dir>), at `scale` times the bodies' frames */
    asset: z.string(),
    /** where the head sits on the neck, in the head's px */
    neck: Vec2,
    scale: z.number().positive().default(1),
    /** rows (in the bodies' px) of skin kept below the neckline when the head is put on a frame */
    overlap: z.number().int().nonnegative().default(3),
  }),
  slots: z.record(z.string(), KitSlot).default({}),
  parts: z.record(z.string().regex(/^[a-z0-9][a-z0-9-_]*$/), KitPart).default({}),
  rules: z
    .object({
      /** parts that never go together */
      excludes: z.array(z.array(z.string()).min(2)).default([]),
      /** a part → the one used instead under a hat */
      underHat: z.record(z.string(), z.string()).default({}),
    })
    .prefault({}),
  tints: z.record(z.string(), TintBand).default({}),
  /** body → the tint keys its frames are split into (the visitor's top and trousers) */
  bodyTints: z.record(z.string(), z.array(z.string())).default({}),
  /** how a part is cut from its painting over the bare head (people.py's cut_part) */
  cut: z
    .object({
      /** colour or alpha difference from the bare head that counts as painted (0–1) */
      threshold: z.number().min(0).max(1).default(0.09),
      /** pieces smaller than this (head px) are re-rendering specks */
      minArea: z.number().int().nonnegative().default(250),
      /** colours never part of a part: what the bare head was painted wearing */
      exclude: z.array(TintBand).default([]),
    })
    .prefault({}),
  /** body → false: its frames keep their own head (no head lock) */
  lock: z.record(z.string(), z.boolean()).default({}),
  /** px of underpaint grown inside a part's edge over the head, at the head's scale */
  skirt: z.number().int().nonnegative().default(3),
  /** body → animation → drawn direction → one anchor per frame (flipped directions mirror their source's) */
  anchors: z.record(z.string(), z.record(z.string(), z.record(z.string(), z.array(KitAnchor)))).default({}),
  /** joint → body → animation → drawn direction → its point per frame (canvas px), for slots that follow a joint */
  joints: z.record(z.string(), z.record(z.string(), z.record(z.string(), z.record(z.string(), z.array(Vec2))))).default({}),
  /** the last kit_sweep */
  sweep: z
    .object({
      at: z.string(),
      count: z.number().int(),
      frames: z.number().int(),
      issues: z.array(z.object({ kind: z.string(), where: z.string(), parts: z.array(z.string()).default([]), message: z.string() })).default([]),
    })
    .optional(),
});
export type KitRecord = z.infer<typeof KitRecord>;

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
  /** animation → its own collision (Phase 19), exported in the same <id>-collision item */
  collisions: z.record(z.string(), AnimationCollision).optional(),
  rig: Rig.optional(),
  cutout: CutoutConfig.optional(),
  normalMap: NormalMapConfig.optional(),
  pixelate: PixelateConfig.optional(),
  proxy: ProxyModel.optional(),
  /** this asset's changes to its kind's camera (style.views), e.g. a vehicle among props drawn from higher up */
  view: ViewPatch.optional(),
  /** a 3D model of the asset (Phase 7): generate_model, the Model page's box editor, or a proxy's GLB */
  model: ModelRecord.optional(),
  /** earlier models (newest last), rigs included, kept when a new one replaced them: asset_revert puts one back */
  modelHistory: z.array(ModelRecord).optional(),
  /** kind 'kit' (Phase 13): bodies, a head, slots and parts */
  kit: KitRecord.optional(),
  /** kind 'tileset': its tiles' metadata */
  tileset: TilesetInfo.optional(),
  /** palette_swap copies: the asset this one's raw frames come from */
  derivedFrom: z.object({ assetId: z.string() }).optional(),
  /** kind 'reference': labels for its images and where they came from */
  reference: ReferenceInfo.optional(),
  /**
   * Subject references every generation for this asset uses when a call passes none:
   * "ref:<asset>" (all its images), "ref:<asset>/<n or label>", frame references or project-relative paths
   */
  references: z.array(z.string()).optional(),
  status: z.enum(['draft', 'approved', 'rejected']).default('draft'),
  /**
   * The angle each drawn still was really drawn at (Phase 14, direction_audit):
   * "<animation>/<direction>" → yaw (the direction convention: s 0, e 90, w −90)
   * and pitch, from fitting the model to it (with its IoU) or judged by eye.
   */
  drawnAt: z
    .record(z.string(), z.object({ yaw: z.number(), pitch: z.number(), iou: z.number().optional(), source: z.enum(['model', 'vision', 'human']), at: z.string() }))
    .optional(),
  /**
   * Where this prop stood in the scene mockup it was cut from (Phase 17): the
   * scene, the box in its image, where the prop's pivot lands there (its
   * px), the mockup-to-working scale it was cut at, and its draw order.
   */
  placement: z
    .object({
      scene: z.string(),
      bbox: z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() }),
      x: z.number(),
      y: z.number(),
      scale: z.number().positive().default(1),
      z: z.number().default(0),
      /** the layer it came from */
      source: z.string().optional(),
    })
    .optional(),
  /** standing direction notes for this asset (Phase 16): added to every prompt for it */
  directionNotes: z.array(DirectionNote).default([]),
  /**
   * The last art review (qa_review, Phase 15): findings judged by eye (the
   * MCP client's vision, or the web app's assistant), each a numbered mark on
   * a frame, with a Fix this that queues an edit task for it.
   */
  review: z
    .object({
      at: z.string(),
      by: z.enum(['vision', 'assistant', 'human']),
      stage: z.enum(['raw', 'frames']),
      summary: z.string().optional(),
      findings: z.array(
        z.object({
          severity: z.enum(['error', 'warn', 'note']),
          mark: z.lazy(() => Annotation),
          /** the task Fix this queued for it */
          task: z.string().optional(),
        })
      ),
    })
    .optional(),
  /** the last qa_report (Phase 12): asset stages tell from it whether QA is older than the frames */
  qa: z
    .object({
      at: z.string(),
      status: z.enum(['pass', 'warn', 'fail']),
      stage: z.enum(['raw', 'frames']),
      counts: z.object({ error: z.number().int().nonnegative(), warn: z.number().int().nonnegative(), info: z.number().int().nonnegative() }),
      /** its errors and warnings, the first 12: next steps name them */
      issues: z.array(z.object({ level: z.enum(['error', 'warn', 'info']), where: z.string(), message: z.string() })).default([]),
    })
    .optional(),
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

// -----------------------------------------------------------------------------
// motions/<id>.json — 3D motions (Phase 8), in a game and in the shared library
// -----------------------------------------------------------------------------

const Quat = z.tuple([z.number(), z.number(), z.number(), z.number()]);
/** [first, last] frames, inclusive */
const FrameRange = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]);

export const MotionSourceKind = z.enum(['bvh', 'fbx', 'gltf', 'vrma', 'smpl', 'meshy', 'skeleton', 'blend', 'video', 'other']);

/**
 * Bone rotations over time for any humanoid (SPEC §6.8): local quaternions per
 * VRM humanoid bone in normalised space, sampled at fps, and the hips' path in
 * hip heights.
 */
export const Motion = z
  .object({
    version: z.literal(1).default(1),
    id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/, 'lowercase letters, digits, - and _'),
    name: z.string().default(''),
    bones: z.literal('vrm-humanoid').default('vrm-humanoid'),
    fps: z.number().positive(),
    frames: z.number().int().min(1),
    /** the last frame runs into the first */
    loop: z.boolean().default(false),
    /** frame ranges with each foot planted */
    contacts: z.object({ leftFoot: z.array(FrameRange).default([]), rightFoot: z.array(FrameRange).default([]) }).prefault({}),
    root: z.object({
      /** forward travel taken out (kept in travel for root motion) */
      inPlace: z.boolean().default(true),
      /** the hips per frame, in hip heights: y is their height (about 1 standing), x and z what's left of travel */
      translation: z.array(V3),
      /** the travel taken out over the whole clip, hip heights */
      travel: V3.optional(),
    }),
    /** bone → one local rotation [x, y, z, w] per frame; bones left out are identity */
    rotations: z.record(z.string(), z.array(Quat)),
    source: z
      .object({
        kind: MotionSourceKind,
        file: z.string().optional(),
        license: z.string().optional(),
        /** false: the file mustn't be published (Mixamo) */
        redistributable: z.boolean().default(true),
        /** Meshy's animation library id */
        actionId: z.number().int().optional(),
        note: z.string().optional(),
      })
      .prefault({ kind: 'other' }),
    tags: z.array(z.string()).default([]),
    /** what it's for, or how it differs from its neighbours (motion_edit { notes }) */
    notes: z.string().optional(),
  })
  .superRefine((m, ctx) => {
    if (m.root.translation.length !== m.frames) ctx.addIssue({ code: 'custom', message: `root.translation has ${m.root.translation.length} frames, not ${m.frames}` });
    for (const [bone, list] of Object.entries(m.rotations)) {
      if (list.length !== m.frames) ctx.addIssue({ code: 'custom', message: `rotations.${bone} has ${list.length} frames, not ${m.frames}` });
    }
  });
export type Motion = z.infer<typeof Motion>;

/** One motion_edit, as kept in a motion's history (ids, renames and saveAs aren't steps) */
export const MotionEditStep = z
  .object({
    trim: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]).optional(),
    cycle: z.union([z.literal(true), z.object({ start: z.number().int().nonnegative(), period: z.number().int().min(2) })]).optional(),
    loop: z.union([z.number().int().nonnegative(), z.boolean()]).optional(),
    mirror: z.boolean().optional(),
    turn: z.union([z.number(), z.literal('front')]).optional(),
    neutralise: z.record(z.string(), z.number().min(0).max(1)).optional(),
    speed: z.number().positive().optional(),
    duration: z.number().positive().optional(),
    frames: z.number().int().min(2).optional(),
    fps: z.number().positive().optional(),
    inPlace: z.boolean().optional(),
    name: z.string().optional(),
    notes: z.string().optional(),
    tags: z.array(z.string()).optional(),
    addTags: z.array(z.string()).optional(),
    removeTags: z.array(z.string()).optional(),
  })
  .strict();
export type MotionEditStep = z.infer<typeof MotionEditStep>;

const MotionHistoryEntry = z.object({ edit: MotionEditStep, notes: z.array(z.string()).default([]), at: z.string() });

/**
 * motions/.history/<id>.json: a motion's edits, kept so they can be undone. The
 * motion file is always `original` with `steps` replayed in order, so undo,
 * redo and revert only change which steps apply.
 */
export const MotionHistory = z.object({
  version: z.literal(1).default(1),
  /** the motion as imported (or as it was when first edited) */
  original: Motion,
  /** made by motion_edit { saveAs } from this motion (its edits are the steps) */
  from: z.string().optional(),
  /** applied edits, oldest first */
  steps: z.array(MotionHistoryEntry).default([]),
  /** undone edits, the next to redo last; a new edit clears them */
  undone: z.array(MotionHistoryEntry).default([]),
  /** sha1 of the motion file these steps wrote: a file changed some other way starts a new history */
  head: z.string(),
});
export type MotionHistory = z.infer<typeof MotionHistory>;

// -----------------------------------------------------------------------------
// tasks/<id>/task.json — work you ask Claude for (the reverse of a human request)
// -----------------------------------------------------------------------------

export const TaskKind = z.enum(['brief', 'edit', 'regenerate', 'animate', 'pose', 'variations', 'reference', 'note', 'recipe']);
export type TaskKind = z.infer<typeof TaskKind>;
export const TaskStatus = z.enum(['draft', 'queued', 'claimed', 'review', 'done', 'blocked', 'cancelled']);
export type TaskStatus = z.infer<typeof TaskStatus>;
export const TaskMode = z.enum(['auto', 'candidates', 'plan']);
export type TaskMode = z.infer<typeof TaskMode>;

/** Which part of the asset a task covers. Frames are 1-based and inclusive. */
export const TaskScope = z
  .object({
    stage: z.enum(['raw', 'frames']).default('frames'),
    animation: z.string().optional(),
    directions: z.array(z.string()).optional(),
    frames: z.tuple([z.number().int().positive(), z.number().int().positive()]).optional(),
  })
  .refine(s => !s.frames || s.frames[0] <= s.frames[1], 'frames: [first, last] with first ≤ last');
export type TaskScope = z.infer<typeof TaskScope>;

/** "<animation>/<direction>/<frame>": a frame reference without the stage (that's scope.stage) */
export const FrameAt = z.string().regex(/^[^/]+\/[^/]+\/\d+$/, 'animation/direction/frame');
const Point = z.tuple([z.number(), z.number()]);

export const Annotation = z.discriminatedUnion('type', [
  z.object({ id: z.number().int().positive(), type: z.literal('box'), at: FrameAt, rect: Rect, note: z.string().default(''), colour: Hex.optional() }),
  z.object({ id: z.number().int().positive(), type: z.literal('pin'), at: FrameAt, x: z.number(), y: z.number(), note: z.string().default(''), colour: Hex.optional() }),
  z.object({ id: z.number().int().positive(), type: z.literal('stroke'), at: FrameAt, points: z.array(Point).min(2), arrow: z.boolean().default(false), note: z.string().default(''), colour: Hex.optional() }),
]);
export type Annotation = z.infer<typeof Annotation>;

export const ThreadEntry = z.object({
  from: z.enum(['you', 'claude']),
  at: z.string(),
  text: z.string(),
  /** what the entry did: a question blocks the task, an answer or a reopen queues it again */
  kind: z.enum(['note', 'question', 'answer', 'plan', 'reopen', 'status']).default('note'),
});
export type ThreadEntry = z.infer<typeof ThreadEntry>;

/** One animation a brief asks for: frames, fps and beats in words, or a skeleton motion to follow */
export const BriefAnimation = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/, 'lowercase letters, digits, - and _'),
  frames: z.number().int().positive().optional(),
  fps: z.number().positive().optional(),
  mode: SpriteMode.optional(),
  /** the beats in words: "contact on 1 and 5, arms swing opposite" */
  beats: z.string().optional(),
  /** a motion of the project's skeleton to draw it from (animate_from_skeleton) */
  motion: z.string().optional(),
});
export type BriefAnimation = z.infer<typeof BriefAnimation>;
export const TaskBrief = z.object({
  animations: z.array(BriefAnimation).default([]),
  /** a recipe task (Phase 12): the recipe that needs judgement, and its inputs */
  recipe: z.object({ id: z.string(), args: z.record(z.string(), z.unknown()).default({}) }).optional(),
});

export const Task = z.object({
  version: z.literal(1).default(1),
  id: z.string().regex(/^tsk_[a-z0-9]+$/),
  /** goes up on every write; a write based on an older rev is refused */
  rev: z.number().int().nonnegative().default(0),
  kind: TaskKind,
  title: z.string().min(1),
  status: TaskStatus.default('draft'),
  /** queue position: lower first, then oldest */
  priority: z.number().default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** who wrote it: tasks Claude creates start as drafts */
  createdBy: z.enum(['you', 'claude']).default('you'),
  assetId: z.string().optional(),
  scope: TaskScope.optional(),
  /** the user's words: Claude never rewrites them */
  instructions: z.string().default(''),
  annotations: z.array(Annotation).default([]),
  attachments: z
    .object({
      mask: z.string().optional(),
      /** the frame the mask was painted on (default: the scope's first frame) */
      maskAt: FrameAt.optional(),
      paintover: z.string().optional(),
      paintoverAt: FrameAt.optional(),
      references: z.array(z.string()).default([]),
      /** style references for this task, relative to art/style/ (a brief's "draw it like this") */
      styleReferences: z.array(z.string()).default([]),
    })
    .prefault({}),
  /** a new-asset brief (kind "brief"): the animations wanted, beyond the still */
  brief: TaskBrief.optional(),
  policy: z
    .object({
      mode: TaskMode.optional(),
      maxUsd: z.number().nonnegative().optional(),
    })
    .prefault({}),
  dependsOn: z.array(z.string()).default([]),
  claim: z.object({ session: z.string(), pid: z.number().int(), at: z.string() }).optional(),
  /** "<animation>/<direction>" → the generation it came from when the task was claimed */
  baseline: z.record(z.string(), z.string()).optional(),
  /** a review request that left these notes, when the task came from Request changes */
  fromRequest: z.string().optional(),
  result: z
    .object({
      summary: z.string(),
      generations: z.array(z.string()).default([]),
      requests: z.array(z.string()).default([]),
      usd: z.number().nullable().default(null),
      /** raw amounts per "<provider>:<unit>" */
      units: z.record(z.string(), z.number()).default({}),
      at: z.string(),
      /** Reject: the scope put back to its baseline */
      reverted: z.object({ at: z.string(), restored: z.array(z.string()), warnings: z.array(z.string()).default([]) }).optional(),
    })
    .optional(),
  thread: z.array(ThreadEntry).default([]),
});
export type Task = z.infer<typeof Task>;

/**
 * A task template (Phase 16): instructions you reuse ("our walk: 8 frames,
 * contacts 1 and 5, these beats"), in art/templates/<id>.json, picked in New
 * task, New asset and a recipe's form.
 */
export const TaskTemplate = z.object({
  version: z.literal(1).default(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/, 'lowercase letters, digits, - and _'),
  title: z.string().min(1),
  /** what it's for, shown where it's picked */
  description: z.string().optional(),
  kind: TaskKind.optional(),
  instructions: z.string().default(''),
  /** the scope without an asset: stage, animation, directions */
  scope: z.object({ stage: z.enum(['raw', 'frames']).optional(), animation: z.string().optional(), directions: z.array(z.string()).optional() }).optional(),
  /** a brief's animations (New asset) */
  animations: z.array(BriefAnimation).default([]),
  policy: z.object({ mode: TaskMode.optional(), maxUsd: z.number().nonnegative().optional() }).optional(),
  /** a recipe's inputs: the recipe, and the arguments it fills in */
  recipe: z.object({ id: z.string(), args: z.record(z.string(), z.unknown()).default({}) }).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TaskTemplate = z.infer<typeof TaskTemplate>;
