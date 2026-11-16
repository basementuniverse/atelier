/**
 * Models built from boxes, cylinders and spheres (the Model page's box editor,
 * SPEC §12 Phase 7 step 6). Shared by the web app (its preview) and Node (the
 * GLB that's saved), so both are the same geometry.
 *
 * The source image is projected onto the shapes as their texture, from the
 * view it was drawn at: each vertex's UV is where it lands in the image. Faces
 * that view never saw (turned away from it) get their own material, marked
 * `extras.unseen`, in the shape's colour, so a redraw knows to invent them.
 */

import { DEG, multiply, rotationX, rotationY, transformDirection, transformPoint, translation, viewCamera } from './camera.js';

function rotationZ(rad) {
  const m = new Float64Array(16);
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  m[10] = 1;
  m[15] = 1;
  return m;
}

/** A shape's placement: rotate about x, then y, then z, then move to its position */
export function shapeMatrix(shape) {
  const [rx, ry, rz] = shape.rotation ?? [0, 0, 0];
  const [x, y, z] = shape.position;
  return multiply(translation(x, y, z), multiply(rotationZ(rz * DEG), multiply(rotationY(ry * DEG), rotationX(rx * DEG))));
}

/** Unit geometry (size 1 in every axis, centred), as faces: { positions, normals, indices } with flat or smooth normals */
function unitGeometry(type, segments = 24) {
  const positions = [];
  const normals = [];
  const indices = [];
  const quad = (a, b, c, d, n) => {
    const base = positions.length / 3;
    for (const p of [a, b, c, d]) {
      positions.push(...p);
      normals.push(...n);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  if (type === 'box') {
    const h = 0.5;
    quad([-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h], [0, 0, 1]);
    quad([h, -h, -h], [-h, -h, -h], [-h, h, -h], [h, h, -h], [0, 0, -1]);
    quad([h, -h, h], [h, -h, -h], [h, h, -h], [h, h, h], [1, 0, 0]);
    quad([-h, -h, -h], [-h, -h, h], [-h, h, h], [-h, h, -h], [-1, 0, 0]);
    quad([-h, h, h], [h, h, h], [h, h, -h], [-h, h, -h], [0, 1, 0]);
    quad([-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h], [0, -1, 0]);
  } else if (type === 'cylinder') {
    const n = segments;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      const p0 = [Math.sin(a0) * 0.5, Math.cos(a0) * 0.5];
      const p1 = [Math.sin(a1) * 0.5, Math.cos(a1) * 0.5];
      // sides, smooth
      const base = positions.length / 3;
      positions.push(p0[0], -0.5, p0[1], p1[0], -0.5, p1[1], p1[0], 0.5, p1[1], p0[0], 0.5, p0[1]);
      normals.push(Math.sin(a0), 0, Math.cos(a0), Math.sin(a1), 0, Math.cos(a1), Math.sin(a1), 0, Math.cos(a1), Math.sin(a0), 0, Math.cos(a0));
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      // caps
      for (const [y, ny] of [[0.5, 1], [-0.5, -1]]) {
        const c = positions.length / 3;
        positions.push(0, y, 0, p0[0], y, p0[1], p1[0], y, p1[1]);
        normals.push(0, ny, 0, 0, ny, 0, 0, ny, 0);
        indices.push(...(ny > 0 ? [c, c + 1, c + 2] : [c, c + 2, c + 1]));
      }
    }
  } else if (type === 'sphere') {
    const rings = Math.max(6, Math.round(segments / 2));
    const n = segments;
    for (let r = 0; r <= rings; r++) {
      const theta = (r / rings) * Math.PI;
      for (let i = 0; i <= n; i++) {
        const phi = (i / n) * Math.PI * 2;
        const x = Math.sin(theta) * Math.sin(phi);
        const y = Math.cos(theta);
        const z = Math.sin(theta) * Math.cos(phi);
        positions.push(x * 0.5, y * 0.5, z * 0.5);
        normals.push(x, y, z);
      }
    }
    for (let r = 0; r < rings; r++) {
      for (let i = 0; i < n; i++) {
        const a = r * (n + 1) + i;
        const b = a + n + 1;
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  } else {
    throw new Error(`Unknown primitive "${type}"`);
  }
  return { positions, normals, indices };
}

const hexToRgb = hex => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return [0.62, 0.62, 0.62, 1];
  const v = parseInt(m[1], 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255, 1];
};

/**
 * Meshes for a list of shapes, in world space. With `texture` (the view the
 * source was drawn at: { pitch, yaw, scale, origin, width, height }), faces
 * the view saw are UV-mapped onto the source (material texture 0); the rest
 * are split off into an `unseen` mesh per shape.
 */
export function primitiveMeshes(shapes, texture) {
  const meshes = [];
  const camera = texture ? viewCamera({ pitch: texture.pitch, yaw: texture.yaw, width: texture.width, height: texture.height, scale: texture.scale, origin: texture.origin }) : null;
  shapes.forEach((shape, part) => {
    const geo = unitGeometry(shape.type);
    const [sx, sy, sz] = shape.size;
    const m = shapeMatrix(shape);
    const colour = hexToRgb(shape.colour);
    const seen = { positions: [], normals: [], uvs: [], indices: [] };
    const unseen = { positions: [], normals: [], indices: [] };
    const world = [];
    const wnorm = [];
    for (let i = 0; i < geo.positions.length; i += 3) {
      world.push(transformPoint(m, [geo.positions[i] * sx, geo.positions[i + 1] * sy, geo.positions[i + 2] * sz]));
      // a scaled shape's normals go through the inverse scale
      const n = transformDirection(m, [geo.normals[i] / sx, geo.normals[i + 1] / sy, geo.normals[i + 2] / sz]);
      const len = Math.hypot(n[0], n[1], n[2]) || 1;
      wnorm.push([n[0] / len, n[1] / len, n[2] / len]);
    }
    const remap = [new Map(), new Map()];
    const add = (target, which, i) => {
      const map = remap[which];
      if (map.has(i)) return map.get(i);
      const at = target.positions.length / 3;
      target.positions.push(world[i][0], world[i][1], world[i][2]);
      target.normals.push(...wnorm[i]);
      if (which === 0 && camera) {
        const p = camera.project(world[i]);
        target.uvs.push(p.x / texture.width, p.y / texture.height);
      }
      map.set(i, at);
      return at;
    };
    for (let t = 0; t < geo.indices.length; t += 3) {
      const [a, b, c] = [geo.indices[t], geo.indices[t + 1], geo.indices[t + 2]];
      let visible = !!camera;
      if (camera) {
        // the face's normal from its corners, in camera space: facing away means the source never showed it
        const u = [world[b][0] - world[a][0], world[b][1] - world[a][1], world[b][2] - world[a][2]];
        const v = [world[c][0] - world[a][0], world[c][1] - world[a][1], world[c][2] - world[a][2]];
        const fn = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const cz = transformDirection(camera.rotation, fn)[2];
        visible = cz > 1e-9 * Math.hypot(fn[0], fn[1], fn[2]);
      }
      const target = visible ? seen : unseen;
      const which = visible ? 0 : 1;
      target.indices.push(add(target, which, a), add(target, which, b), add(target, which, c));
    }
    const name = shape.name || `${shape.type}-${part + 1}`;
    if (seen.indices.length) {
      meshes.push({
        name,
        positions: Float32Array.from(seen.positions),
        normals: Float32Array.from(seen.normals),
        uvs: camera ? Float32Array.from(seen.uvs) : null,
        colors: null,
        indices: Uint32Array.from(seen.indices),
        material: { name: `${name}-seen`, color: camera ? [1, 1, 1, 1] : colour, texture: camera ? 0 : null, texCoord: 0, alphaMode: 'OPAQUE', alphaCutoff: 0.5, doubleSided: true, extras: { part } },
      });
    }
    if (unseen.indices.length) {
      meshes.push({
        name: `${name}-unseen`,
        positions: Float32Array.from(unseen.positions),
        normals: Float32Array.from(unseen.normals),
        uvs: null,
        colors: null,
        indices: Uint32Array.from(unseen.indices),
        material: { name: `${name}-unseen`, color: colour, texture: null, texCoord: 0, alphaMode: 'OPAQUE', alphaCutoff: 0.5, doubleSided: true, extras: { part, unseen: true } },
      });
    }
  });
  return meshes;
}

/**
 * Texture padding: transparent texels take the colour of the nearest opaque
 * one, and every texel becomes opaque, so shapes that reach past the source's
 * outline show its edge colours instead of black. Changes `img` in place.
 *
 * @param {{ width: number, height: number, data: Uint8Array | Uint8ClampedArray }} img
 */
export function bleedTexture(img, threshold = 127) {
  const { width: w, height: h, data } = img;
  const filled = new Uint8Array(w * h);
  let frontier = [];
  for (let i = 0; i < w * h; i++) {
    if (data[i * 4 + 3] > threshold) {
      filled[i] = 1;
      frontier.push(i);
    }
  }
  if (!frontier.length) return img;
  // breadth-first from the outline: each ring takes the average of its filled neighbours
  while (frontier.length) {
    const next = [];
    const seen = new Set();
    for (const i of frontier) {
      const x = i % w, y = (i / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (filled[j] || seen.has(j)) continue;
        seen.add(j);
        next.push(j);
      }
    }
    for (const j of next) {
      const x = j % w, y = (j / w) | 0;
      let r = 0, g = 0, b = 0, n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const k = ny * w + nx;
        if (!filled[k]) continue;
        r += data[k * 4];
        g += data[k * 4 + 1];
        b += data[k * 4 + 2];
        n++;
      }
      data[j * 4] = Math.round(r / n);
      data[j * 4 + 1] = Math.round(g / n);
      data[j * 4 + 2] = Math.round(b / n);
    }
    for (const j of next) filled[j] = 1;
    frontier = next;
  }
  for (let i = 0; i < w * h; i++) data[i * 4 + 3] = 255;
  return img;
}
