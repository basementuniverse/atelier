import type { AssetRecord, StyleGuide } from './schema.js';
import { COMPASS_16, YAW_32, YAW_STEP_32, facingOfYaw, mirrorOf, nearestCompass, wrap, yawName, yawOf } from './directions.js';
import { projectOffset, viewCamera, type Camera, type CameraMode } from '../../web/render/camera.js';

/**
 * The game's camera as numbers (SPEC §6.8 "The view"): `style.views`, each
 * direction's yaw, and the projection skeletons and renders share. The maths is
 * in web/render/camera.js, which the web app loads too.
 *
 * Yaw is how far a figure is turned from facing the camera, positive towards
 * facing screen-right: s 0, se 45, e 90, n 180, w −90. That is Ludo's camera
 * rotation mapping as found live (§9.2).
 */

export { projectOffset, viewCamera, type Camera, type CameraMode };
export { COMPASS_16, YAW_32, YAW_STEP_32, facingOfYaw, mirrorOf, nearestCompass, wrap, yawName, yawOf };

/** Pitch by the view PixelLab is asked to draw: the numbers §6.6 has always used */
export const PITCH_BY_VIEW: Record<string, number> = { side: 0, 'low top-down': 30, 'high top-down': 50 };

export type View = { pitch: number; mode: CameraMode; fov: number };

/** What a camera is chosen by (Phase 11): an asset's kind and its own changes */
export type ViewSubject = Pick<AssetRecord, 'kind'> & { view?: AssetRecord['view'] };

/** Where an asset's camera came from: the game's default, its kind's, or its own */
export type ViewSource = 'default' | 'kind' | 'asset';

/** The pitch the projection implies, when no camera sets one: side 0, three-quarter 30, top-down 50 */
function projectionPitch(style: StyleGuide): number {
  const byProjection = style.projection === 'side' ? 'side' : style.projection === 'top-down' ? 'high top-down' : 'low top-down';
  return PITCH_BY_VIEW[style.providerStyle.pixellab.view ?? byProjection];
}

/**
 * The camera an asset is drawn and rendered at: style.views.default, changed by
 * its kind's (views.byKind) and then by its own (asset.view). With no asset, the
 * default. `source` names the most specific layer that set anything, and
 * `pitchFrom` the one that set the pitch.
 */
export function viewSourceOf(style: StyleGuide, asset?: ViewSubject): View & { directions?: string; source: ViewSource; pitchFrom: ViewSource | 'projection'; kind?: string } {
  const base = style.views.default;
  const byKind = asset ? style.views.byKind[asset.kind] : undefined;
  const own = asset?.view;
  const set = (v?: Record<string, unknown>) => !!v && Object.values(v).some(x => x !== undefined);
  const source: ViewSource = set(own) ? 'asset' : set(byKind) ? 'kind' : 'default';
  const pitchFrom = own?.pitch !== undefined ? 'asset' : byKind?.pitch !== undefined ? 'kind' : base.pitch !== undefined ? 'default' : 'projection';
  const pitch = own?.pitch ?? byKind?.pitch ?? base.pitch ?? projectionPitch(style);
  return {
    pitch,
    mode: own?.mode ?? byKind?.mode ?? base.mode,
    fov: own?.fov ?? byKind?.fov ?? base.fov,
    directions: own?.directions ?? byKind?.directions ?? base.directions,
    source,
    pitchFrom,
    ...(asset ? { kind: asset.kind } : {}),
  };
}

/** Degrees an asset's camera looks down (the game's default camera with no asset) */
export function pitchOf(style: StyleGuide, asset?: ViewSubject): number {
  return viewSourceOf(style, asset).pitch;
}

/** An asset's camera (the game's default camera with no asset) */
export function viewOf(style: StyleGuide, asset?: ViewSubject): View {
  const v = viewSourceOf(style, asset);
  return { pitch: v.pitch, mode: v.mode, fov: v.fov };
}

/** Words for where a camera came from, for the Model page and tool results */
export function describeViewSource(v: ReturnType<typeof viewSourceOf>): string {
  const from = v.source === 'asset' ? "the asset's own camera" : v.source === 'kind' ? `the camera for ${v.kind ?? 'its kind'} assets (style.views.byKind.${v.kind})` : "the game's default camera (style.views.default)";
  return `${from}: pitch ${v.pitch}°${v.pitchFrom === 'projection' ? " (from the projection: no camera sets one)" : ''}, ${v.mode}`;
}

/**
 * §6.6 step 4: a move of (forward, down) by a figure facing (fx, fy) lands on
 * screen at (forward·fx, down·cos p + forward·fy·sin p). This is camera.js's
 * projectOffset for a move along the figure's front, written out so the
 * compass directions stay exact (test/view.test.ts checks they agree).
 */
export function projectMove(pitch: number, face: { x: number; y: number }, forward: number, down: number): { x: number; y: number } {
  const p = (pitch * Math.PI) / 180;
  return { x: forward * face.x, y: down * Math.cos(p) + forward * face.y * Math.sin(p) };
}
