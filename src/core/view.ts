import type { StyleGuide } from './schema.js';
import { COMPASS_16, YAW_32, YAW_STEP_32, facingOfYaw, mirrorOf, nearestCompass, wrap, yawName, yawOf } from './directions.js';
import { projectOffset, viewCamera, type Camera, type CameraMode } from '../../web/render/camera.js';

/**
 * The game's camera as numbers (SPEC §6.8 "The view"): `style.view`, each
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

/** Degrees the game's camera looks down: style.view.pitch, else from the projection (side 0, three-quarter 30, top-down 50) */
export function pitchOf(style: StyleGuide): number {
  if (style.view.pitch !== undefined) return style.view.pitch;
  const byProjection = style.projection === 'side' ? 'side' : style.projection === 'top-down' ? 'high top-down' : 'low top-down';
  return PITCH_BY_VIEW[style.providerStyle.pixellab.view ?? byProjection];
}

export function viewOf(style: StyleGuide): View {
  return { pitch: pitchOf(style), mode: style.view.mode, fov: style.view.fov };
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
