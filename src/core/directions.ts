/**
 * Direction names are free-form strings (the sprite component accepts any),
 * but Atelier understands a few conventions so it can talk to providers and
 * mirror sensibly.
 */

export const PRESETS: Record<string, string[]> = {
  /** Top-down 3/4 view, 8-way (also compass-8) */
  '8': ['s', 'sw', 'w', 'nw', 'n', 'ne', 'e', 'se'],
  /** Top-down 3/4 view, 4-way */
  '4': ['s', 'w', 'n', 'e'],
  /** Side-scroller */
  side: ['left', 'right'],
  /** Single-facing (props, UI, abstract games) */
  '1': ['default'],
};


/** Our names → PixelLab's Direction enum */
const TO_PROVIDER: Record<string, string> = {
  n: 'north',
  ne: 'north-east',
  e: 'east',
  se: 'south-east',
  s: 'south',
  sw: 'south-west',
  w: 'west',
  nw: 'north-west',
  up: 'north',
  down: 'south',
  left: 'west',
  right: 'east',
  north: 'north',
  'north-east': 'north-east',
  east: 'east',
  'south-east': 'south-east',
  south: 'south',
  'south-west': 'south-west',
  west: 'west',
  'north-west': 'north-west',
};

export function toProviderDirection(name: string): string | undefined {
  return TO_PROVIDER[name.toLowerCase()];
}

/** Provider direction name → the asset's own name for it */
export function fromProviderDirection(
  providerName: string,
  assetDirections: string[]
): string | undefined {
  const wanted = providerName.toLowerCase();
  return assetDirections.find(d => toProviderDirection(d) === wanted);
}

/**
 * Default mirror map: east-facing directions (yaw between 0 and 180, exclusive)
 * are flips of their west-facing mirror images (yaw θ → −θ), for any naming:
 * { e: w, ne: nw, se: sw }, { right: left }, { ese: wsw … }, { y090: y270 … }.
 * Returns target → source.
 */
export function defaultMirror(directions: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of directions) {
    const yaw = yawOf(d);
    if (yaw === undefined || yaw <= 0 || yaw >= 180) continue;
    const source = mirrorOf(d, directions);
    if (source) out[d] = source;
  }
  return out;
}

export function resolveDirections(input: string | string[]): string[] {
  if (Array.isArray(input)) return input;
  const preset = PRESETS[input];
  if (!preset) {
    throw new Error(
      `Unknown direction preset "${input}". Use one of ${Object.keys(PRESETS).join(', ')} or a list of names.`
    );
  }
  return [...preset];
}

/** Every direction we need to actually generate (i.e. not produced by mirroring) */
export function generatedDirections(
  directions: string[],
  mirror: Record<string, string>
): string[] {
  return directions.filter(d => !(d in mirror));
}

/** Directions to generate for a request: non-mirrored, plus the source of any requested mirror target */
export function directionsToGenerate(
  asset: { directions: string[]; mirror: Record<string, string> },
  requested?: string[]
): string[] {
  const req = (requested ?? asset.directions).filter(d => asset.directions.includes(d));
  const out = generatedDirections(req, asset.mirror);
  for (const d of req) {
    const src = asset.mirror[d];
    if (src && !out.includes(src)) out.push(src);
  }
  return out;
}

// -----------------------------------------------------------------------------
// Yaw (SPEC §6.8): how far a figure is turned from facing the camera
// -----------------------------------------------------------------------------

/** Compass names in yaw order from s, clockwise seen from above (s, ssw, sw … sse) */
export const COMPASS_16 = ['s', 'ssw', 'sw', 'wsw', 'w', 'wnw', 'nw', 'nnw', 'n', 'nne', 'ne', 'ene', 'e', 'ese', 'se', 'sse'];

const COMPASS_YAW: Record<string, number> = Object.fromEntries(COMPASS_16.map((d, i) => [d, wrap(-i * 22.5)]));
const PROVIDER_YAW: Record<string, number> = {
  south: 0,
  'south-west': -45,
  west: -90,
  'north-west': -135,
  north: 180,
  'north-east': 135,
  east: 90,
  'south-east': 45,
};

/** yaw-32: 11.25° steps, named by whole degrees (y000, y011, y023 … y349) */
export const YAW_STEP_32 = 11.25;
export const YAW_32 = Array.from({ length: 32 }, (_, i) => yawName(i * YAW_STEP_32));

/** A yaw in (−180, 180] */
export function wrap(deg: number): number {
  let d = ((deg % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return d === 0 ? 0 : d;
}

/** The yaw-32 style name for a yaw: y000 … y359, by whole degrees */
export function yawName(deg: number): string {
  const d = ((Math.round(deg) % 360) + 360) % 360;
  return `y${String(d).padStart(3, '0')}`;
}

/**
 * A direction's yaw, or undefined for names with no compass meaning
 * (`default`). Knows our compass names (8 and 16), side-view names, PixelLab's
 * names and yNNN names; a yNNN that rounds from an 11.25° step is that step.
 */
export function yawOf(direction: string): number | undefined {
  const d = direction.toLowerCase();
  if (d in COMPASS_YAW) return COMPASS_YAW[d];
  const m = /^y(\d{3})$/.exec(d);
  if (m) {
    const deg = Number(m[1]);
    const step = Math.round(deg / YAW_STEP_32);
    return wrap(yawName(step * YAW_STEP_32) === d ? step * YAW_STEP_32 : deg);
  }
  const provider = toProviderDirection(d);
  return provider ? PROVIDER_YAW[provider] : undefined;
}

/** How a figure facing this way lies on the ground: x right, y towards the camera. `default` faces the camera. */
export function facingOfYaw(yaw: number | undefined): { x: number; y: number } {
  const y = yaw ?? 0;
  const exact: Record<number, { x: number; y: number }> = {
    0: { x: 0, y: 1 },
    45: { x: Math.SQRT1_2, y: Math.SQRT1_2 },
    90: { x: 1, y: 0 },
    135: { x: Math.SQRT1_2, y: -Math.SQRT1_2 },
    180: { x: 0, y: -1 },
    [-135]: { x: -Math.SQRT1_2, y: -Math.SQRT1_2 },
    [-90]: { x: -1, y: 0 },
    [-45]: { x: -Math.SQRT1_2, y: Math.SQRT1_2 },
  };
  return exact[y] ?? { x: Math.sin((y * Math.PI) / 180), y: Math.cos((y * Math.PI) / 180) };
}

/** The direction among `directions` that is this one's mirror image (yaw θ → −θ) */
export function mirrorOf(direction: string, directions: string[]): string | undefined {
  const yaw = yawOf(direction);
  if (yaw === undefined) return undefined;
  const want = wrap(-yaw);
  if (want === yaw) return undefined;
  return directions.find(d => d !== direction && yawOf(d) === want);
}

/** The nearest of PixelLab's 8 directions, for providers that take only those */
export function nearestCompass(direction: string): string | undefined {
  const yaw = yawOf(direction);
  if (yaw === undefined) return undefined;
  let best: string | undefined;
  let bestDiff = Infinity;
  for (const [name, y] of Object.entries(PROVIDER_YAW)) {
    const diff = Math.abs(wrap(yaw - y));
    if (diff < bestDiff - 1e-9) {
      best = name;
      bestDiff = diff;
    }
  }
  return best;
}

PRESETS['compass-4'] = PRESETS['4'];
PRESETS['compass-8'] = PRESETS['8'];
/** 16 compass directions, for rendered models (s, ssw, sw … sse) */
PRESETS['compass-16'] = COMPASS_16;
/** 32 directions 11.25° apart, named by whole degrees of yaw (y000, y011 … y349) */
PRESETS['yaw-32'] = YAW_32;
