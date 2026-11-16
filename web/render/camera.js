/**
 * The game's camera, as numbers (SPEC §6.8 "The view"). Shared by the web app
 * and by Node (src/core/view.ts, src/core/render.ts), so the Model page shows
 * exactly what a tool writes.
 *
 * Axes: +Y up, a model's front faces +Z (direction `s`), and positive yaw turns
 * the figure to face screen-right (`e` is 90). The camera looks down at the
 * figure by `pitch` degrees from level. Matrices are column-major, as three.js
 * keeps them (`elements`), so the two can be compared directly.
 *
 * A render is framed in pixels: `scale` px per world unit at the camera's
 * target (the world origin, the ground under the pivot), and `origin`, the
 * pixel the origin lands on. Orthographic and perspective cameras agree there,
 * so switching mode keeps a model's size at its feet.
 */

export const DEG = Math.PI / 180;

/** a·b for column-major 4×4 matrices */
export function multiply(a, b) {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
  return out;
}

export function identity() {
  const m = new Float64Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function rotationX(rad) {
  const m = identity();
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  m[5] = c;
  m[6] = s;
  m[9] = -s;
  m[10] = c;
  return m;
}

export function rotationY(rad) {
  const m = identity();
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  m[0] = c;
  m[2] = -s;
  m[8] = s;
  m[10] = c;
  return m;
}

export function translation(x, y, z) {
  const m = identity();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
}

export function scaling(x, y, z) {
  const m = identity();
  m[0] = x;
  m[5] = y;
  m[10] = z;
  return m;
}

/** From a translation, a unit quaternion [x, y, z, w] and a scale, as glTF nodes give them */
export function compose(t, q, s) {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const m = new Float64Array(16);
  m[0] = (1 - (yy + zz)) * s[0];
  m[1] = (xy + wz) * s[0];
  m[2] = (xz - wy) * s[0];
  m[4] = (xy - wz) * s[1];
  m[5] = (1 - (xx + zz)) * s[1];
  m[6] = (yz + wx) * s[1];
  m[8] = (xz + wy) * s[2];
  m[9] = (yz - wx) * s[2];
  m[10] = (1 - (xx + yy)) * s[2];
  m[12] = t[0];
  m[13] = t[1];
  m[14] = t[2];
  m[15] = 1;
  return m;
}

/** three.js's Matrix4.makeOrthographic (WebGL clip space, z in −1…1) */
export function orthographic(left, right, top, bottom, near, far) {
  const m = new Float64Array(16);
  const w = 1 / (right - left);
  const h = 1 / (top - bottom);
  const p = 1 / (far - near);
  m[0] = 2 * w;
  m[5] = 2 * h;
  m[10] = -2 * p;
  m[12] = -(right + left) * w;
  m[13] = -(top + bottom) * h;
  m[14] = -(far + near) * p;
  m[15] = 1;
  return m;
}

/** three.js's Matrix4.makePerspective with an off-axis frustum on the near plane */
export function perspective(left, right, top, bottom, near, far) {
  const m = new Float64Array(16);
  m[0] = (2 * near) / (right - left);
  m[5] = (2 * near) / (top - bottom);
  m[8] = (right + left) / (right - left);
  m[9] = (top + bottom) / (top - bottom);
  m[10] = -(far + near) / (far - near);
  m[11] = -1;
  m[14] = (-2 * far * near) / (far - near);
  return m;
}

/** M·[x, y, z, 1] */
export function transformPoint(m, p) {
  const [x, y, z] = p;
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
    m[3] * x + m[7] * y + m[11] * z + m[15],
  ];
}

/** M·[x, y, z, 0], for normals under a rotation */
export function transformDirection(m, d) {
  const [x, y, z] = d;
  return [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
}

/**
 * The rotation that takes world space into camera space: turn the figure by
 * its yaw, then tilt the world towards the camera by the pitch. In camera
 * space x is screen-right, y is screen-up and +z points at the camera.
 */
export function viewRotation(pitch, yaw) {
  return multiply(rotationX(pitch * DEG), rotationY(yaw * DEG));
}

/**
 * Where a world offset lands on screen at scale 1, with y down. With pitch p
 * and a figure facing (fx, fy) on the ground (x right, y towards the camera),
 * a move of (forward, down) lands at (forward·fx, down·cos p + forward·fy·sin p):
 * the projection SPEC §6.6 step 4 uses for skeletons.
 */
export function projectOffset(pitch, yaw, v) {
  const [x, y] = transformPoint(viewRotation(pitch, yaw), v);
  return { x, y: -y };
}

/**
 * A camera for one render.
 *
 * @param {object} o
 * @param {number} o.pitch degrees down from level
 * @param {number} [o.yaw] degrees the figure is turned (positive: towards facing screen-right)
 * @param {'orthographic'|'perspective'} [o.mode]
 * @param {number} [o.fov] vertical degrees, perspective only
 * @param {number} o.width image px
 * @param {number} o.height image px
 * @param {number} o.scale px per world unit at the target
 * @param {{x:number,y:number}} o.origin pixel the world origin lands on (pixel edges are integers)
 * @param {number} [o.radius] the model's reach from the origin, for the depth range
 */
export function viewCamera(o) {
  const { pitch, yaw = 0, mode = 'orthographic', fov = 30, width, height, scale, origin } = o;
  const radius = Math.max(1e-6, o.radius ?? Math.max(width, height) / scale);
  const rotation = viewRotation(pitch, yaw);
  // the world's height at the target is height / scale; a perspective camera
  // sits where that fills its field of view, but never inside the model
  const framing = height / scale / (2 * Math.tan((fov * DEG) / 2));
  const distance = mode === 'perspective' ? Math.max(framing, radius * 1.5) : radius * 3 + 1;
  const view = multiply(translation(0, 0, -distance), rotation);
  const near = mode === 'perspective' ? Math.max(distance - radius * 1.5, distance * 0.01) : distance - radius * 2;
  const far = distance + radius * 2;
  // the frustum at the target, in world units
  const left = -origin.x / scale;
  const right = (width - origin.x) / scale;
  const top = origin.y / scale;
  const bottom = (origin.y - height) / scale;
  const projection =
    mode === 'perspective'
      ? perspective((left * near) / distance, (right * near) / distance, (top * near) / distance, (bottom * near) / distance, near, far)
      : orthographic(left, right, top, bottom, near, far);
  const viewProjection = multiply(projection, view);
  return {
    pitch,
    yaw,
    mode,
    fov,
    width,
    height,
    scale,
    origin,
    distance,
    near,
    far,
    rotation,
    view,
    projection,
    viewProjection,
    /** a world point → pixel x, y (y down) and depth (−1 near … 1 far) */
    project(p) {
      const [x, y, z, w] = transformPoint(viewProjection, p);
      return { x: ((x / w + 1) / 2) * width, y: ((1 - y / w) / 2) * height, depth: z / w, w };
    },
  };
}

/**
 * The scale that fits every given view of some points into a frame with the
 * origin fixed: one scale for every direction, so a model's size agrees
 * between them. `fill` leaves a margin (0.9: like fitting a provider image).
 */
export function fitScale(points, views, frame) {
  const { width, height, origin, fill = 0.9 } = frame;
  let best = Infinity;
  for (const { pitch, yaw } of views) {
    const r = viewRotation(pitch, yaw);
    let left = 0, right = 0, up = 0, down = 0;
    for (let i = 0; i < points.length; i += 3) {
      const [x, y] = transformPoint(r, [points[i], points[i + 1], points[i + 2]]);
      if (x < left) left = x;
      if (x > right) right = x;
      if (y > up) up = y;
      if (-y > down) down = -y;
    }
    // room on each side of the origin, in px, over the reach on that side
    const limits = [
      left < 0 ? origin.x / -left : Infinity,
      right > 0 ? (width - origin.x) / right : Infinity,
      up > 0 ? origin.y / up : Infinity,
      down > 0 ? (height - origin.y) / down : Infinity,
    ];
    best = Math.min(best, ...limits);
  }
  return Number.isFinite(best) ? best * fill : 1;
}
