/**
 * Direction names are free-form strings (the sprite component accepts any),
 * but Atelier understands a few conventions so it can talk to providers and
 * mirror sensibly.
 */

export const PRESETS: Record<string, string[]> = {
  /** Top-down 3/4 view, 8-way */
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

/** Opposite on the horizontal axis (for default mirror maps) */
const HORIZONTAL_MIRROR: Record<string, string> = {
  e: 'w',
  w: 'e',
  ne: 'nw',
  nw: 'ne',
  se: 'sw',
  sw: 'se',
  right: 'left',
  left: 'right',
};

/**
 * Default mirror map: east-facing directions are flips of west-facing ones.
 * Returns target → source.
 */
export function defaultMirror(directions: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of directions) {
    const isEastward = ['e', 'ne', 'se', 'right'].includes(d);
    const source = HORIZONTAL_MIRROR[d];
    if (isEastward && source && directions.includes(source)) {
      out[d] = source;
    }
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
