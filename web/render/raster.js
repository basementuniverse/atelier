/**
 * Atelier's renderer (SPEC §12 Phase 7 step 3): a small software rasteriser,
 * shared by the web app and Node, so a tool's render and the Model page's are
 * the same pixels on any machine. Sprites are small, so plain JS is fast
 * enough, and plain float maths is deterministic where WebGL isn't (drivers
 * differ): a model and a view always give the same bytes.
 *
 * Passes, each an RGBA image the size of the render:
 *   colour   unlit albedo (base colour × vertex colour × texture), alpha = coverage
 *   lit      the albedo under one light (camera space: x right, y up, z towards the viewer)
 *   depth    grey, light = near, over the model's own depth range (as depth/)
 *   normals  camera-space normals, green up (as normals/), alpha = coverage
 *   mask     white where the model covers
 *   parts    a flat colour per part (mesh), for picking and cut-outs; `partIds` has the indices
 *
 * Shading is deferred: the rasteriser keeps the nearest triangle per sample,
 * and each pass shades only what's visible. `supersample` renders n×n samples
 * per pixel and averages them, for smooth edges (painted and pre-rendered
 * styles); 1 gives hard pixel edges.
 */

import { multiply, rotationY, DEG, transformDirection, transformPoint } from './camera.js';

export const PASSES = ['colour', 'lit', 'depth', 'normals', 'mask', 'parts'];

/** A distinct colour per part index */
export function partColour(i) {
  const hue = (i * 137.508) % 360;
  const s = 0.65;
  const l = i % 2 ? 0.45 : 0.6;
  const f = n => {
    const k = (n + hue / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  };
  return [f(0), f(8), f(4)];
}

/** The model's own turn, so its front faces s: a rotation about y */
export function frontMatrix(yaw = 0) {
  return rotationY((yaw || 0) * DEG);
}

/** Sample an RGBA texture at (u, v), bilinear, wrapping */
function sample(tex, u, v, out) {
  const w = tex.width;
  const h = tex.height;
  const x = (u - Math.floor(u)) * w - 0.5;
  const y = (v - Math.floor(v)) * h - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const d = tex.data;
  const at = (xx, yy) => (((yy % h) + h) % h) * w + (((xx % w) + w) % w);
  const i00 = at(x0, y0) * 4, i10 = at(x0 + 1, y0) * 4, i01 = at(x0, y0 + 1) * 4, i11 = at(x0 + 1, y0 + 1) * 4;
  for (let c = 0; c < 4; c++) {
    const top = d[i00 + c] + (d[i10 + c] - d[i00 + c]) * fx;
    const bottom = d[i01 + c] + (d[i11 + c] - d[i01 + c]) * fx;
    out[c] = (top + (bottom - top) * fy) / 255;
  }
  return out;
}

/**
 * Render a scene (from gltf.js's loadScene) through a camera (camera.js's viewCamera).
 *
 * @param {{ meshes: any[] }} scene
 * @param {ReturnType<import('./camera.js').viewCamera>} camera
 * @param {object} [opts]
 * @param {string[]} [opts.passes] default ['colour']
 * @param {({ width: number, height: number, data: Uint8Array | Uint8ClampedArray } | null)[]} [opts.textures] decoded scene.images, by index
 * @param {ArrayLike<number>} [opts.model] a matrix applied to the scene first (frontMatrix)
 * @param {number} [opts.supersample] samples per pixel along each axis (default 1)
 * @param {{ direction?: number[], ambient?: number }} [opts.light] camera space, pointing at the light
 * @param {boolean} [opts.uvs] also return out.uvs: each pixel's texture coordinates
 */
export function render(scene, camera, opts = {}) {
  const passes = opts.passes ?? ['colour'];
  const ss = Math.max(1, Math.round(opts.supersample ?? 1));
  const W = camera.width * ss;
  const H = camera.height * ss;
  const N = W * H;
  const zbuf = new Float64Array(N).fill(Infinity);
  const triOf = new Int32Array(N).fill(-1);
  const meshOf = new Int32Array(N).fill(-1);
  const b1buf = new Float32Array(N);
  const b2buf = new Float32Array(N);
  const textures = opts.textures ?? [];
  const model = opts.model ?? null;
  const toClip = model ? multiply(camera.viewProjection, model) : camera.viewProjection;
  const toCamera = model ? multiply(camera.rotation, model) : camera.rotation;
  const texel = [0, 0, 0, 0];

  const prepared = scene.meshes.map((mesh, mi) => {
    const p = mesh.positions;
    const count = p.length / 3;
    const sx = new Float64Array(count);
    const sy = new Float64Array(count);
    const sz = new Float64Array(count);
    const iw = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const [x, y, z, w] = transformPoint(toClip, [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]);
      iw[i] = w > 1e-9 ? 1 / w : 0;
      sx[i] = ((x * iw[i] + 1) / 2) * W;
      sy[i] = ((1 - y * iw[i]) / 2) * H;
      sz[i] = z * iw[i];
    }
    const mat = mesh.material ?? {};
    const tex = mat.texture !== null && mat.texture !== undefined ? textures[mat.texture] ?? null : null;
    const masked = mat.alphaMode === 'MASK';
    return { mesh, mi, sx, sy, sz, iw, tex, masked };
  });

  // rasterise: nearest triangle per sample, top-left fill rule
  for (const pm of prepared) {
    const { mesh, mi, sx, sy, sz, iw, tex, masked } = pm;
    const idx = mesh.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      if (!iw[a] || !iw[b] || !iw[c]) continue; // behind the camera
      const ax = sx[a], ay = sy[a], bx = sx[b], by = sy[b], cx = sx[c], cy = sy[c];
      let area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (!area || !Number.isFinite(area)) continue;
      // wind every triangle the same way: models are drawn double-sided
      let B = b, C = c, Bx = bx, By = by, Cx = cx, Cy = cy;
      if (area < 0) {
        B = c; C = b; Bx = cx; By = cy; Cx = bx; Cy = by;
        area = -area;
      }
      const minX = Math.max(0, Math.floor(Math.min(ax, Bx, Cx)));
      const maxX = Math.min(W - 1, Math.ceil(Math.max(ax, Bx, Cx)));
      const minY = Math.max(0, Math.floor(Math.min(ay, By, Cy)));
      const maxY = Math.min(H - 1, Math.ceil(Math.max(ay, By, Cy)));
      if (minX > maxX || minY > maxY) continue;
      // edge e0 is opposite a (B→C), e1 opposite B (C→a), e2 opposite C (a→B)
      const e0x = Cx - Bx, e0y = Cy - By;
      const e1x = ax - Cx, e1y = ay - Cy;
      const e2x = Bx - ax, e2y = By - ay;
      // top-left rule: a sample exactly on an edge belongs to one triangle only
      const tl = (ex, ey) => (ey < 0 || (ey === 0 && ex > 0) ? 0 : -1e-12);
      const bias0 = tl(e0x, e0y), bias1 = tl(e1x, e1y), bias2 = tl(e2x, e2y);
      const inv = 1 / area;
      const za = sz[a], zb = sz[B], zc = sz[C];
      const wa = iw[a], wb = iw[B], wc = iw[C];
      for (let y = minY; y <= maxY; y++) {
        const py = y + 0.5;
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          const w0 = e0x * (py - By) - e0y * (px - Bx);
          const w1 = e1x * (py - Cy) - e1y * (px - Cx);
          const w2 = e2x * (py - ay) - e2y * (px - ax);
          if (w0 + bias0 < 0 || w1 + bias1 < 0 || w2 + bias2 < 0) continue;
          const l0 = w0 * inv, l1 = w1 * inv, l2 = w2 * inv;
          const z = l0 * za + l1 * zb + l2 * zc;
          const i = y * W + x;
          if (z >= zbuf[i] || z < -1 || z > 1) continue;
          // perspective-correct weights (all 1/w are 1 for an orthographic camera)
          const q0 = l0 * wa, q1 = l1 * wb, q2 = l2 * wc;
          const qs = q0 + q1 + q2;
          const k1 = q1 / qs, k2 = q2 / qs;
          if (masked) {
            const alpha = albedoAt(mesh, tex, a, B, C, 1 - k1 - k2, k1, k2, texel)[3];
            if (alpha < (mesh.material.alphaCutoff ?? 0.5)) continue;
          }
          zbuf[i] = z;
          triOf[i] = t;
          meshOf[i] = mi;
          // stored against the original vertex order, so shading needn't know about the swap
          if (B === b) {
            b1buf[i] = k1;
            b2buf[i] = k2;
          } else {
            b1buf[i] = k2;
            b2buf[i] = k1;
          }
        }
      }
    }
  }

  // the depth range of what's visible, for the depth pass
  let zNear = Infinity, zFar = -Infinity;
  for (let i = 0; i < N; i++) {
    if (triOf[i] < 0) continue;
    if (zbuf[i] < zNear) zNear = zbuf[i];
    if (zbuf[i] > zFar) zFar = zbuf[i];
  }
  const zSpan = zFar - zNear || 1;

  const light = opts.light?.direction ?? [-0.5, 0.6, 0.62];
  const ll = Math.hypot(light[0], light[1], light[2]) || 1;
  const L = [light[0] / ll, light[1] / ll, light[2] / ll];
  const ambient = opts.light?.ambient ?? 0.4;

  const out = {};
  const big = {};
  for (const pass of passes) big[pass] = new Float32Array(N * 4);
  const partIds = passes.includes('parts') ? new Int32Array(camera.width * camera.height).fill(-1) : null;
  const wantAlbedo = passes.includes('colour') || passes.includes('lit');
  const wantNormal = passes.includes('normals') || passes.includes('lit');
  const albedo = [0, 0, 0, 0];
  const normal = [0, 0, 0];

  for (let i = 0; i < N; i++) {
    const t = triOf[i];
    if (t < 0) continue;
    const pm = prepared[meshOf[i]];
    const mesh = pm.mesh;
    const a = mesh.indices[t], b = mesh.indices[t + 1], c = mesh.indices[t + 2];
    const k1 = b1buf[i], k2 = b2buf[i], k0 = 1 - k1 - k2;
    if (wantAlbedo) albedoAt(mesh, pm.tex, a, b, c, k0, k1, k2, albedo);
    if (wantNormal) normalAt(mesh, toCamera, a, b, c, k0, k1, k2, normal);
    const o = i * 4;
    if (big.colour) {
      big.colour[o] = albedo[0];
      big.colour[o + 1] = albedo[1];
      big.colour[o + 2] = albedo[2];
      big.colour[o + 3] = 1;
    }
    if (big.lit) {
      const shade = ambient + (1 - ambient) * Math.max(0, normal[0] * L[0] + normal[1] * L[1] + normal[2] * L[2]);
      big.lit[o] = Math.min(1, albedo[0] * shade);
      big.lit[o + 1] = Math.min(1, albedo[1] * shade);
      big.lit[o + 2] = Math.min(1, albedo[2] * shade);
      big.lit[o + 3] = 1;
    }
    if (big.normals) {
      big.normals[o] = (normal[0] + 1) / 2;
      big.normals[o + 1] = (normal[1] + 1) / 2;
      big.normals[o + 2] = (normal[2] + 1) / 2;
      big.normals[o + 3] = 1;
    }
    if (big.depth) {
      const v = 1 - (zbuf[i] - zNear) / zSpan;
      big.depth[o] = big.depth[o + 1] = big.depth[o + 2] = v;
      big.depth[o + 3] = 1;
    }
    if (big.mask) {
      big.mask[o] = big.mask[o + 1] = big.mask[o + 2] = 1;
      big.mask[o + 3] = 1;
    }
    if (big.parts) {
      const part = mesh.material?.extras?.part ?? pm.mi;
      const [r, g, bl] = partColour(part);
      big.parts[o] = r / 255;
      big.parts[o + 1] = g / 255;
      big.parts[o + 2] = bl / 255;
      big.parts[o + 3] = 1;
    }
  }

  // down to the output size: average the samples, colour weighted by coverage
  const w = camera.width;
  const h = camera.height;
  for (const pass of passes) {
    const src = big[pass];
    const dst = new Uint8ClampedArray(w * h * 4);
    const n = ss * ss;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0, a = 0;
        for (let sy = 0; sy < ss; sy++) {
          for (let sx = 0; sx < ss; sx++) {
            const o = ((y * ss + sy) * W + x * ss + sx) * 4;
            const alpha = src[o + 3];
            r += src[o] * alpha;
            g += src[o + 1] * alpha;
            b += src[o + 2] * alpha;
            a += alpha;
          }
        }
        const o = (y * w + x) * 4;
        if (a > 0) {
          dst[o] = Math.round((r / a) * 255);
          dst[o + 1] = Math.round((g / a) * 255);
          dst[o + 2] = Math.round((b / a) * 255);
          dst[o + 3] = Math.round((a / n) * 255);
        } else if (pass === 'normals') {
          dst[o] = 128;
          dst[o + 1] = 128;
          dst[o + 2] = 255;
        }
      }
    }
    out[pass] = { width: w, height: h, data: dst };
  }
  if (partIds) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // the part at the pixel's centre sample
        const i = (y * ss + (ss >> 1)) * W + x * ss + (ss >> 1);
        if (triOf[i] >= 0) partIds[y * w + x] = prepared[meshOf[i]].mesh.material?.extras?.part ?? meshOf[i];
      }
    }
    out.partIds = partIds;
  }
  if (opts.uvs) {
    // texture coordinates at each pixel's centre sample (NaN off the model or where a mesh has none): painting on a render lands on texels
    const uvs = new Float32Array(w * h * 2).fill(NaN);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * ss + (ss >> 1)) * W + x * ss + (ss >> 1);
        const t = triOf[i];
        if (t < 0) continue;
        const mesh = prepared[meshOf[i]].mesh;
        const uv = mesh.uvs;
        if (!uv) continue;
        const a = mesh.indices[t], b = mesh.indices[t + 1], c = mesh.indices[t + 2];
        const k1 = b1buf[i], k2 = b2buf[i], k0 = 1 - k1 - k2;
        uvs[(y * w + x) * 2] = uv[a * 2] * k0 + uv[b * 2] * k1 + uv[c * 2] * k2;
        uvs[(y * w + x) * 2 + 1] = uv[a * 2 + 1] * k0 + uv[b * 2 + 1] * k1 + uv[c * 2 + 1] * k2;
      }
    }
    out.uvs = uvs;
  }
  return out;
}

function albedoAt(mesh, tex, a, b, c, k0, k1, k2, out) {
  const m = mesh.material?.color ?? [1, 1, 1, 1];
  let r = m[0], g = m[1], bl = m[2], al = m[3] ?? 1;
  const col = mesh.colors;
  if (col) {
    r *= col[a * 4] * k0 + col[b * 4] * k1 + col[c * 4] * k2;
    g *= col[a * 4 + 1] * k0 + col[b * 4 + 1] * k1 + col[c * 4 + 1] * k2;
    bl *= col[a * 4 + 2] * k0 + col[b * 4 + 2] * k1 + col[c * 4 + 2] * k2;
    al *= col[a * 4 + 3] * k0 + col[b * 4 + 3] * k1 + col[c * 4 + 3] * k2;
  }
  const uv = mesh.uvs;
  if (tex && uv) {
    const u = uv[a * 2] * k0 + uv[b * 2] * k1 + uv[c * 2] * k2;
    const v = uv[a * 2 + 1] * k0 + uv[b * 2 + 1] * k1 + uv[c * 2 + 1] * k2;
    const s = sample(tex, u, v, [0, 0, 0, 0]);
    r *= s[0];
    g *= s[1];
    bl *= s[2];
    al *= s[3];
  }
  out[0] = Math.min(1, Math.max(0, r));
  out[1] = Math.min(1, Math.max(0, g));
  out[2] = Math.min(1, Math.max(0, bl));
  out[3] = Math.min(1, Math.max(0, al));
  return out;
}

function normalAt(mesh, toCamera, a, b, c, k0, k1, k2, out) {
  const p = mesh.positions;
  let nx, ny, nz;
  const n = mesh.normals;
  if (n) {
    nx = n[a * 3] * k0 + n[b * 3] * k1 + n[c * 3] * k2;
    ny = n[a * 3 + 1] * k0 + n[b * 3 + 1] * k1 + n[c * 3 + 1] * k2;
    nz = n[a * 3 + 2] * k0 + n[b * 3 + 2] * k1 + n[c * 3 + 2] * k2;
  } else {
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    nx = uy * vz - uz * vy;
    ny = uz * vx - ux * vz;
    nz = ux * vy - uy * vx;
  }
  let [x, y, z] = transformDirection(toCamera, [nx, ny, nz]);
  const len = Math.hypot(x, y, z) || 1;
  x /= len;
  y /= len;
  z /= len;
  // double-sided: a face seen from behind shows its other side
  if (z < 0) {
    x = -x;
    y = -y;
    z = -z;
  }
  out[0] = x;
  out[1] = y;
  out[2] = z;
  return out;
}

/** Points of a scene as one flat array, optionally through a matrix (for fitScale) */
export function scenePoints(scene, model) {
  let total = 0;
  for (const m of scene.meshes) total += m.positions.length;
  const out = new Float64Array(total);
  let at = 0;
  for (const m of scene.meshes) {
    const p = m.positions;
    for (let i = 0; i < p.length; i += 3) {
      const q = model ? transformPoint(model, [p[i], p[i + 1], p[i + 2]]) : [p[i], p[i + 1], p[i + 2]];
      out[at++] = q[0];
      out[at++] = q[1];
      out[at++] = q[2];
    }
  }
  return out;
}

/**
 * Set a scene on the ground in place: the lowest point at y = 0, the
 * footprint's centre at x = z = 0 (SPEC §6.8: the ground under the pivot).
 * Returns the reach from the origin, for cameras' depth ranges.
 */
export function groundScene(scene) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const m of scene.meshes) {
    const p = m.positions;
    for (let i = 0; i < p.length; i += 3) for (let c = 0; c < 3; c++) {
      if (p[i + c] < min[c]) min[c] = p[i + c];
      if (p[i + c] > max[c]) max[c] = p[i + c];
    }
  }
  if (!Number.isFinite(min[0])) return { radius: 1, size: [0, 0, 0] };
  const dx = -(min[0] + max[0]) / 2;
  const dy = -min[1];
  const dz = -(min[2] + max[2]) / 2;
  let radius = 0;
  for (const m of scene.meshes) {
    const p = m.positions;
    for (let i = 0; i < p.length; i += 3) {
      p[i] += dx;
      p[i + 1] += dy;
      p[i + 2] += dz;
      radius = Math.max(radius, Math.hypot(p[i], p[i + 1], p[i + 2]));
    }
  }
  scene.bounds = { min: [min[0] + dx, 0, min[2] + dz], max: [max[0] + dx, max[1] + dy, max[2] + dz] };
  // how far it moved: another renderer (Blender) sets the file on the same spot
  scene.offset = [dx, dy, dz];
  return { radius: radius || 1, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}
