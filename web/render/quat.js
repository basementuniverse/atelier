/**
 * Quaternions [x, y, z, w] and 3-vectors, for motions (Phase 8). Shared by
 * Node and the browser. Rotations are active and right-handed, composed as
 * three.js does: mul(a, b) applies b first, then a.
 */

export const IDENTITY = [0, 0, 0, 1];
const DEG = Math.PI / 180;

export function mul(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function conj(q) {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function normalize(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** v rotated by q */
export function rotate(q, v) {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  // t = 2 q.xyz × v; v' = v + w t + q.xyz × t
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

export function axisAngle(axis, rad) {
  const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const s = Math.sin(rad / 2);
  return [(axis[0] / l) * s, (axis[1] / l) * s, (axis[2] / l) * s, Math.cos(rad / 2)];
}

/** From a rotation vector (axis × angle in radians), as SMPL stores poses */
export function fromRotationVector(v) {
  const angle = Math.hypot(v[0], v[1], v[2]);
  return angle < 1e-12 ? [0, 0, 0, 1] : axisAngle(v, angle);
}

export const rotX = deg => axisAngle([1, 0, 0], deg * DEG);
export const rotY = deg => axisAngle([0, 1, 0], deg * DEG);
export const rotZ = deg => axisAngle([0, 0, 1], deg * DEG);

/**
 * Euler angles in degrees, applied as their axes are listed in `order`
 * (intrinsic): 'ZXY' is Rz · Rx · Ry, the way BVH channels compose.
 */
export function fromEuler(angles, order) {
  let q = [0, 0, 0, 1];
  for (let i = 0; i < order.length; i++) {
    const axis = order[i].toUpperCase();
    const r = axis === 'X' ? rotX(angles[i]) : axis === 'Y' ? rotY(angles[i]) : rotZ(angles[i]);
    q = mul(q, r);
  }
  return q;
}

/** The shortest rotation taking direction a to direction b */
export function fromTo(a, b) {
  const la = Math.hypot(a[0], a[1], a[2]) || 1;
  const lb = Math.hypot(b[0], b[1], b[2]) || 1;
  const u = [a[0] / la, a[1] / la, a[2] / la];
  const v = [b[0] / lb, b[1] / lb, b[2] / lb];
  const d = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  if (d < -0.999999) {
    // opposite: any perpendicular axis
    const axis = Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]);
    return axisAngle(axis, Math.PI);
  }
  const c = cross(u, v);
  return normalize([c[0], c[1], c[2], 1 + d]);
}

/**
 * The rotation taking one frame to another, each given by two directions
 * (a primary, held exactly, and a secondary that fixes the twist about it).
 */
export function fromFrames(primaryA, secondaryA, primaryB, secondaryB) {
  const q1 = fromTo(primaryA, primaryB);
  const s = rotate(q1, secondaryA);
  // project both secondaries off the primary and turn about it
  const p = norm3(primaryB);
  const proj = v => {
    const d = v[0] * p[0] + v[1] * p[1] + v[2] * p[2];
    return [v[0] - d * p[0], v[1] - d * p[1], v[2] - d * p[2]];
  };
  const a = proj(s);
  const b = proj(secondaryB);
  if (Math.hypot(...a) < 1e-9 || Math.hypot(...b) < 1e-9) return q1;
  // always about the primary, even when a and b are opposite (fromTo would pick any axis, and could tip the primary over)
  const c = cross(a, b);
  const angle = Math.atan2(c[0] * p[0] + c[1] * p[1] + c[2] * p[2], a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
  return mul(axisAngle(p, angle), q1);
}

export function slerp(a, b, t) {
  let [bx, by, bz, bw] = b;
  let d = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (d < 0) {
    d = -d;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (d > 0.9995) return normalize([a[0] + (bx - a[0]) * t, a[1] + (by - a[1]) * t, a[2] + (bz - a[2]) * t, a[3] + (bw - a[3]) * t]);
  const th = Math.acos(d);
  const s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s;
  const wb = Math.sin(t * th) / s;
  return [a[0] * wa + bx * wb, a[1] * wa + by * wb, a[2] * wa + bz * wb, a[3] * wa + bw * wb];
}

/** From a 3 × 3 rotation matrix, rows */
export function fromMatrix3(m) {
  const [[m00, m01, m02], [m10, m11, m12], [m20, m21, m22]] = m;
  const tr = m00 + m11 + m22;
  let q;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  return normalize(q);
}

/** The angle of a rotation, radians */
export function angleOf(q) {
  return 2 * Math.acos(Math.min(1, Math.abs(q[3])));
}

/** Its turn about +Y (the heading), degrees: how far it turns +Z towards +X */
export function yawOfRotation(q) {
  const f = rotate(q, [0, 0, 1]);
  return (Math.atan2(f[0], f[2]) * 180) / Math.PI;
}

export function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function norm3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

export const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len3 = a => Math.hypot(a[0], a[1], a[2]);
