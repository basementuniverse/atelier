/**
 * Skinned, posable glTF models (Phase 9): a rigged GLB's node hierarchy, its
 * meshes in their own space with joint indices and weights, and linear blend
 * skinning for a pose. Shared by Node and the browser, beside gltf.js (which
 * bakes static models into world space) and raster.js (which draws either).
 */

import { compose, multiply, transformDirection, transformPoint } from './camera.js';
import { parseGlb, readAccessor, viewBytes } from './gltf.js';

/** A 4 × 4 inverse (column-major), or identity for a singular matrix */
export function invert(m) {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  const out = new Float64Array(16);
  if (!det) {
    out[0] = out[5] = out[10] = out[15] = 1;
    return out;
  }
  const d = 1 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * d;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * d;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * d;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * d;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * d;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * d;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * d;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * d;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * d;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * d;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * d;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * d;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * d;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * d;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * d;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * d;
  return out;
}

function decomposeMatrix(m) {
  const sx = Math.hypot(m[0], m[1], m[2]);
  const sy = Math.hypot(m[4], m[5], m[6]);
  const sz = Math.hypot(m[8], m[9], m[10]);
  // rotation from the normalised columns (rows of a 3 × 3 for the quaternion)
  const r = [
    [m[0] / sx, m[4] / sy, m[8] / sz],
    [m[1] / sx, m[5] / sy, m[9] / sz],
    [m[2] / sx, m[6] / sy, m[10] / sz],
  ];
  const tr = r[0][0] + r[1][1] + r[2][2];
  let q;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(r[2][1] - r[1][2]) / s, (r[0][2] - r[2][0]) / s, (r[1][0] - r[0][1]) / s, 0.25 * s];
  } else if (r[0][0] > r[1][1] && r[0][0] > r[2][2]) {
    const s = Math.sqrt(1 + r[0][0] - r[1][1] - r[2][2]) * 2;
    q = [0.25 * s, (r[0][1] + r[1][0]) / s, (r[0][2] + r[2][0]) / s, (r[2][1] - r[1][2]) / s];
  } else if (r[1][1] > r[2][2]) {
    const s = Math.sqrt(1 + r[1][1] - r[0][0] - r[2][2]) * 2;
    q = [(r[0][1] + r[1][0]) / s, 0.25 * s, (r[1][2] + r[2][1]) / s, (r[0][2] - r[2][0]) / s];
  } else {
    const s = Math.sqrt(1 + r[2][2] - r[0][0] - r[1][1]) * 2;
    q = [(r[0][2] + r[2][0]) / s, (r[1][2] + r[2][1]) / s, 0.25 * s, (r[1][0] - r[0][1]) / s];
  }
  return { t: [m[12], m[13], m[14]], q, s: [sx, sy, sz] };
}

function materialOf(gltf, index) {
  const m = index !== undefined ? gltf.json.materials?.[index] : undefined;
  const pbr = m?.pbrMetallicRoughness ?? {};
  const tex = pbr.baseColorTexture;
  const source = tex ? gltf.json.textures?.[tex.index]?.source ?? gltf.json.textures?.[tex.index]?.extensions?.EXT_texture_webp?.source : undefined;
  return {
    name: m?.name,
    color: pbr.baseColorFactor ?? [1, 1, 1, 1],
    texture: source ?? null,
    texCoord: tex?.texCoord ?? 0,
    alphaMode: m?.alphaMode ?? 'OPAQUE',
    alphaCutoff: m?.alphaCutoff ?? 0.5,
    doubleSided: !!m?.doubleSided,
    extras: m?.extras ?? {},
  };
}

/**
 * A rigged GLB, posable: nodes (parents first, with rest transforms), meshes
 * in their own space with their skins, and the images. Triangle meshes only.
 */
export function loadRig(input) {
  const gltf = input && input.json ? input : parseGlb(input);
  const { json } = gltf;
  const nodesIn = json.nodes ?? [];
  const parentOf = new Map();
  nodesIn.forEach((n, i) => n.children?.forEach(c => parentOf.set(c, i)));
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? nodesIn.map((_, i) => i).filter(i => !parentOf.has(i));
  const order = [];
  const visit = i => {
    order.push(i);
    for (const c of nodesIn[i].children ?? []) visit(c);
  };
  roots.forEach(visit);
  const nodes = nodesIn.map((n, i) => {
    const rest = n.matrix ? decomposeMatrix(n.matrix) : { t: n.translation ?? [0, 0, 0], q: n.rotation ?? [0, 0, 0, 1], s: n.scale ?? [1, 1, 1] };
    return { name: n.name ?? `node-${i}`, parent: parentOf.has(i) ? parentOf.get(i) : -1, ...rest, mesh: n.mesh, skin: n.skin };
  });
  const skins = (json.skins ?? []).map(s => {
    const n = s.joints.length;
    const ibm = s.inverseBindMatrices !== undefined ? readAccessor(gltf, s.inverseBindMatrices).data : null;
    return {
      joints: s.joints,
      ibm: Array.from({ length: n }, (_, i) => (ibm ? Float64Array.from(ibm.subarray(i * 16, i * 16 + 16)) : Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]))),
    };
  });
  const meshes = [];
  const warnings = [];
  for (const i of order) {
    const node = nodes[i];
    if (node.mesh === undefined) continue;
    for (const prim of json.meshes[node.mesh].primitives) {
      const attrs = prim.attributes ?? {};
      if (attrs.POSITION === undefined) continue;
      if (prim.mode !== undefined && prim.mode !== 4) {
        warnings.push(`Mesh ${node.mesh}: primitive mode ${prim.mode} skipped`);
        continue;
      }
      const pos = readAccessor(gltf, attrs.POSITION);
      const indices = prim.indices !== undefined ? Uint32Array.from(readAccessor(gltf, prim.indices, { float: false }).data) : Uint32Array.from({ length: pos.count }, (_, k) => k);
      const material = materialOf(gltf, prim.material);
      const uvAttr = attrs[`TEXCOORD_${material.texCoord}`];
      let colors = null;
      if (attrs.COLOR_0 !== undefined) {
        const c = readAccessor(gltf, attrs.COLOR_0);
        colors = new Float32Array(pos.count * 4);
        for (let k = 0; k < pos.count; k++) {
          for (let ch = 0; ch < 3; ch++) colors[k * 4 + ch] = c.data[k * c.size + ch];
          colors[k * 4 + 3] = c.size === 4 ? c.data[k * 4 + 3] : 1;
        }
      }
      meshes.push({
        name: node.name,
        node: i,
        skin: node.skin ?? -1,
        positions: Float32Array.from(pos.data),
        normals: attrs.NORMAL !== undefined ? Float32Array.from(readAccessor(gltf, attrs.NORMAL).data) : null,
        uvs: uvAttr !== undefined ? Float32Array.from(readAccessor(gltf, uvAttr).data) : null,
        colors,
        joints: attrs.JOINTS_0 !== undefined ? Uint16Array.from(readAccessor(gltf, attrs.JOINTS_0, { float: false }).data) : null,
        weights: attrs.WEIGHTS_0 !== undefined ? Float32Array.from(readAccessor(gltf, attrs.WEIGHTS_0).data) : null,
        indices,
        material,
      });
    }
  }
  const images = (json.images ?? []).map(img => {
    if (img.bufferView !== undefined) return { mimeType: img.mimeType ?? 'image/png', bytes: viewBytes(gltf, img.bufferView) };
    if (img.uri?.startsWith('data:')) {
      const comma = img.uri.indexOf(',');
      const bin = atob(img.uri.slice(comma + 1));
      const bytes = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
      return { mimeType: img.uri.slice(5, img.uri.indexOf(';')), bytes };
    }
    return null;
  });
  return { gltf, nodes, order, skins, meshes, images, warnings };
}

/** A node's rest local matrix */
export function restLocal(node) {
  const s = node.s;
  return compose(node.t, node.q, Array.isArray(s) ? s : [s, s, s]);
}

/**
 * World matrices for every node. `local` overrides a node's local transform
 * (index → { t?, q? }); `world` sets a node's world matrix outright (its
 * children follow it).
 */
export function nodeWorlds(rig, opts = {}) {
  const out = new Array(rig.nodes.length);
  for (const i of rig.order) {
    const n = rig.nodes[i];
    if (opts.world?.[i]) {
      out[i] = opts.world[i];
      continue;
    }
    const o = opts.local?.[i];
    const local = o ? compose(o.t ?? n.t, o.q ?? n.q, n.s) : restLocal(n);
    out[i] = n.parent >= 0 ? multiply(out[n.parent], local) : local;
  }
  return out;
}

/**
 * The meshes posed, in world space, ready for raster.js: skinned meshes by
 * linear blend skinning (each vertex by up to four joints' world × inverse
 * bind), the rest by their node's world matrix.
 */
export function posedMeshes(rig, worlds) {
  const jointMats = rig.skins.map(s => s.joints.map((j, k) => multiply(worlds[j], s.ibm[k])));
  return rig.meshes.map(m => {
    const n = m.positions.length / 3;
    const positions = new Float32Array(n * 3);
    const normals = m.normals ? new Float32Array(n * 3) : null;
    if (m.skin >= 0 && m.joints && m.weights) {
      const mats = jointMats[m.skin];
      for (let v = 0; v < n; v++) {
        const p = [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]];
        const nn = normals ? [m.normals[v * 3], m.normals[v * 3 + 1], m.normals[v * 3 + 2]] : null;
        let x = 0, y = 0, z = 0, nx = 0, ny = 0, nz = 0, total = 0;
        for (let k = 0; k < 4; k++) {
          const w = m.weights[v * 4 + k];
          if (!w) continue;
          const mat = mats[m.joints[v * 4 + k]];
          if (!mat) continue;
          const q = transformPoint(mat, p);
          x += q[0] * w;
          y += q[1] * w;
          z += q[2] * w;
          if (nn) {
            const d = transformDirection(mat, nn);
            nx += d[0] * w;
            ny += d[1] * w;
            nz += d[2] * w;
          }
          total += w;
        }
        if (!total) {
          // unweighted: where the mesh's own node puts it
          const q = transformPoint(worlds[m.node], p);
          x = q[0];
          y = q[1];
          z = q[2];
          total = 1;
        }
        positions[v * 3] = x / total;
        positions[v * 3 + 1] = y / total;
        positions[v * 3 + 2] = z / total;
        if (normals) {
          const l = Math.hypot(nx, ny, nz) || 1;
          normals[v * 3] = nx / l;
          normals[v * 3 + 1] = ny / l;
          normals[v * 3 + 2] = nz / l;
        }
      }
    } else {
      const mat = worlds[m.node];
      for (let v = 0; v < n; v++) {
        const q = transformPoint(mat, [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]]);
        positions[v * 3] = q[0];
        positions[v * 3 + 1] = q[1];
        positions[v * 3 + 2] = q[2];
        if (normals) {
          const d = transformDirection(mat, [m.normals[v * 3], m.normals[v * 3 + 1], m.normals[v * 3 + 2]]);
          const l = Math.hypot(d[0], d[1], d[2]) || 1;
          normals[v * 3] = d[0] / l;
          normals[v * 3 + 1] = d[1] / l;
          normals[v * 3 + 2] = d[2] / l;
        }
      }
    }
    return { name: m.name, node: m.node, positions, normals, uvs: m.uvs, colors: m.colors, indices: m.indices, material: m.material };
  });
}

/** Each node's world position */
export function nodePositions(worlds) {
  return worlds.map(m => [m[12], m[13], m[14]]);
}
