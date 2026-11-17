/**
 * glTF 2.0 binary (GLB) reading and writing, enough for Atelier's models
 * (SPEC §6.8): triangle meshes with positions, normals, UVs, vertex colours and
 * a base colour (factor and texture), under a node hierarchy. Shared by the web
 * app and Node. Readers for skins and animations (Phases 8–9) build on
 * `parseGlb` and `readAccessor`.
 *
 * Compressed meshes (Draco, meshopt) aren't supported: generators seen so far
 * (trimesh output from Ludo, fal) don't use them, and a clear error beats a
 * silent empty render.
 */

import { compose, identity, multiply, transformDirection, transformPoint } from './camera.js';

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const TYPED = {
  5120: Int8Array,
  5121: Uint8Array,
  5122: Int16Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array,
};
const NORMALISE = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
const UNSUPPORTED = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression'];

function asBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('A GLB must be bytes');
}

function decodeDataUri(uri) {
  const comma = uri.indexOf(',');
  const meta = uri.slice(5, comma);
  const data = uri.slice(comma + 1);
  if (!meta.endsWith(';base64')) return new TextEncoder().encode(decodeURIComponent(data));
  const bin = atob(data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A GLB's JSON and binary chunk. Throws on anything that isn't a version 2 GLB. */
export function parseGlb(input) {
  const bytes = asBytes(input);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || dv.getUint32(0, true) !== GLB_MAGIC) throw new Error('Not a GLB file (no glTF header)');
  if (dv.getUint32(4, true) !== 2) throw new Error(`GLB version ${dv.getUint32(4, true)} isn't supported (only 2)`);
  let offset = 12;
  let json;
  let bin = null;
  while (offset + 8 <= bytes.byteLength) {
    const length = dv.getUint32(offset, true);
    const type = dv.getUint32(offset + 4, true);
    const chunk = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(chunk));
    else if (type === CHUNK_BIN && !bin) bin = chunk;
    offset += 8 + length + ((4 - (length % 4)) % 4);
  }
  if (!json) throw new Error('GLB has no JSON chunk');
  const required = (json.extensionsRequired ?? []).filter(e => UNSUPPORTED.includes(e));
  if (required.length) throw new Error(`This GLB needs ${required.join(', ')}, which Atelier can't read. Re-export it uncompressed (Blender: glTF export without compression).`);
  return { json, bin };
}

function bufferData(gltf, index) {
  const buffer = gltf.json.buffers?.[index];
  if (!buffer) throw new Error(`No buffer ${index}`);
  if (buffer.uri === undefined) {
    if (!gltf.bin) throw new Error('GLB has no binary chunk');
    return gltf.bin;
  }
  if (buffer.uri.startsWith('data:')) return (gltf.dataBuffers ??= {})[index] ??= decodeDataUri(buffer.uri);
  throw new Error(`Buffer ${index} is an external file (${buffer.uri}); only self-contained GLBs are supported`);
}

/** The bytes of a buffer view */
export function viewBytes(gltf, index) {
  const view = gltf.json.bufferViews[index];
  const data = bufferData(gltf, view.buffer);
  return data.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
}

/**
 * An accessor as a flat Float32Array (or the integer type for indices), with
 * its item size. Interleaved views, normalised integers and sparse values are
 * handled.
 */
export function readAccessor(gltf, index, { float = true } = {}) {
  const acc = gltf.json.accessors[index];
  if (!acc) throw new Error(`No accessor ${index}`);
  const size = COMPONENTS[acc.type];
  const Typed = TYPED[acc.componentType];
  if (!size || !Typed) throw new Error(`Accessor ${index}: unsupported type ${acc.type}/${acc.componentType}`);
  const count = acc.count;
  const out = float ? new Float32Array(count * size) : new Uint32Array(count * size);
  const scale = acc.normalized && NORMALISE[acc.componentType] ? 1 / NORMALISE[acc.componentType] : 1;
  if (acc.bufferView !== undefined) {
    const view = gltf.json.bufferViews[acc.bufferView];
    const data = bufferData(gltf, view.buffer);
    const base = data.byteOffset + (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const elementBytes = Typed.BYTES_PER_ELEMENT;
    const stride = view.byteStride || size * elementBytes;
    const dv = new DataView(data.buffer);
    const read = {
      5120: o => dv.getInt8(o),
      5121: o => dv.getUint8(o),
      5122: o => dv.getInt16(o, true),
      5123: o => dv.getUint16(o, true),
      5125: o => dv.getUint32(o, true),
      5126: o => dv.getFloat32(o, true),
    }[acc.componentType];
    for (let i = 0; i < count; i++) {
      const at = base + i * stride;
      for (let c = 0; c < size; c++) {
        const v = read(at + c * elementBytes);
        out[i * size + c] = acc.normalized ? Math.max(v * scale, -1) : v;
      }
    }
  }
  if (acc.sparse) {
    const idx = acc.sparse.indices;
    const val = acc.sparse.values;
    const idxAcc = { bufferView: idx.bufferView, byteOffset: idx.byteOffset, componentType: idx.componentType, count: acc.sparse.count, type: 'SCALAR' };
    const valAcc = { bufferView: val.bufferView, byteOffset: val.byteOffset, componentType: acc.componentType, normalized: acc.normalized, count: acc.sparse.count, type: acc.type };
    const tmp = { ...gltf, json: { ...gltf.json, accessors: [idxAcc, valAcc] } };
    const ids = readAccessor(tmp, 0, { float: false });
    const vals = readAccessor(tmp, 1);
    for (let i = 0; i < ids.length; i++) for (let c = 0; c < size; c++) out[ids[i] * size + c] = vals[i * size + c];
  }
  return { data: out, size, count, min: acc.min, max: acc.max };
}

function nodeMatrix(node) {
  if (node.matrix) return Float64Array.from(node.matrix);
  return compose(node.translation ?? [0, 0, 0], node.rotation ?? [0, 0, 0, 1], node.scale ?? [1, 1, 1]);
}

/** Inverse transpose of a matrix's upper 3×3, for normals */
function normalMatrix(m) {
  const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!det) return m;
  const inv = 1 / det;
  // the inverse's transpose is the cofactor matrix over the determinant
  const out = identity();
  out[0] = A * inv;
  out[1] = B * inv;
  out[2] = C * inv;
  out[4] = -(b * i - c * h) * inv;
  out[5] = (a * i - c * g) * inv;
  out[6] = -(a * h - b * g) * inv;
  out[8] = (b * f - c * e) * inv;
  out[9] = -(a * f - c * d) * inv;
  out[10] = (a * e - b * d) * inv;
  return out;
}

function triangles(mode, indices, vertexCount) {
  const idx = indices ?? Uint32Array.from({ length: vertexCount }, (_, i) => i);
  if (mode === undefined || mode === 4) return idx;
  const out = [];
  if (mode === 5) for (let i = 0; i + 2 < idx.length; i++) out.push(...(i % 2 ? [idx[i + 1], idx[i], idx[i + 2]] : [idx[i], idx[i + 1], idx[i + 2]]));
  else if (mode === 6) for (let i = 1; i + 1 < idx.length; i++) out.push(idx[0], idx[i], idx[i + 1]);
  else return null;
  return Uint32Array.from(out);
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
 * Every triangle mesh in the default scene, in world space, with its material,
 * and the images its textures use (still encoded: decoding is the caller's,
 * since Node and the browser do it differently).
 */
export function loadScene(input) {
  const gltf = input && input.json ? input : parseGlb(input);
  const { json } = gltf;
  const meshes = [];
  const warnings = [];
  const sceneIndex = json.scene ?? 0;
  const roots = json.scenes?.[sceneIndex]?.nodes ?? (json.nodes ?? []).map((_, i) => i).filter(i => !(json.nodes ?? []).some(n => n.children?.includes(i)));
  const visit = (index, parent) => {
    const node = json.nodes[index];
    const world = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) {
      const normals = normalMatrix(world);
      for (const prim of json.meshes[node.mesh].primitives) {
        const attrs = prim.attributes ?? {};
        if (attrs.POSITION === undefined) continue;
        const pos = readAccessor(gltf, attrs.POSITION);
        const idx = prim.indices !== undefined ? readAccessor(gltf, prim.indices, { float: false }).data : undefined;
        const tris = triangles(prim.mode, idx, pos.count);
        if (!tris) {
          warnings.push(`Mesh ${node.mesh}: primitive mode ${prim.mode} (points or lines) skipped`);
          continue;
        }
        const positions = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
          const [x, y, z] = transformPoint(world, [pos.data[i * 3], pos.data[i * 3 + 1], pos.data[i * 3 + 2]]);
          positions[i * 3] = x;
          positions[i * 3 + 1] = y;
          positions[i * 3 + 2] = z;
        }
        let normalData = null;
        if (attrs.NORMAL !== undefined) {
          const n = readAccessor(gltf, attrs.NORMAL).data;
          normalData = new Float32Array(pos.count * 3);
          for (let i = 0; i < pos.count; i++) {
            const [x, y, z] = transformDirection(normals, [n[i * 3], n[i * 3 + 1], n[i * 3 + 2]]);
            const len = Math.hypot(x, y, z) || 1;
            normalData[i * 3] = x / len;
            normalData[i * 3 + 1] = y / len;
            normalData[i * 3 + 2] = z / len;
          }
        }
        const material = materialOf(gltf, prim.material);
        const uvAttr = attrs[`TEXCOORD_${material.texCoord}`];
        const uvs = uvAttr !== undefined ? readAccessor(gltf, uvAttr).data : null;
        let colors = null;
        if (attrs.COLOR_0 !== undefined) {
          const c = readAccessor(gltf, attrs.COLOR_0);
          colors = new Float32Array(pos.count * 4);
          for (let i = 0; i < pos.count; i++) {
            colors[i * 4] = c.data[i * c.size];
            colors[i * 4 + 1] = c.data[i * c.size + 1];
            colors[i * 4 + 2] = c.data[i * c.size + 2];
            colors[i * 4 + 3] = c.size === 4 ? c.data[i * 4 + 3] : 1;
          }
        }
        meshes.push({ name: node.name ?? json.meshes[node.mesh].name ?? `mesh-${node.mesh}`, node: index, positions, normals: normalData, uvs, colors, indices: Uint32Array.from(tris), material });
      }
    }
    for (const child of node.children ?? []) visit(child, world);
  };
  for (const r of roots) visit(r, identity());

  const images = (json.images ?? []).map((img, i) => {
    if (img.bufferView !== undefined) return { mimeType: img.mimeType ?? 'image/png', bytes: viewBytes(gltf, img.bufferView) };
    if (img.uri?.startsWith('data:')) return { mimeType: img.uri.slice(5, img.uri.indexOf(';')), bytes: decodeDataUri(img.uri) };
    warnings.push(`Image ${i} is an external file (${img.uri}) and is left out`);
    return null;
  });
  return { meshes, images, warnings, bounds: boundsOf(meshes) };
}

/** The box round every vertex */
export function boundsOf(meshes) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) {
    const p = m.positions;
    for (let i = 0; i < p.length; i += 3) {
      for (let c = 0; c < 3; c++) {
        if (p[i + c] < min[c]) min[c] = p[i + c];
        if (p[i + c] > max[c]) max[c] = p[i + c];
      }
    }
  }
  return { min, max };
}

/**
 * Write meshes as a GLB. Each mesh is a node (named, so a part can be found
 * again) with one primitive. `images` are encoded PNGs or JPEGs; a material's
 * `texture` is an index into them.
 *
 * @param {{ meshes: { name?: string, positions: Float32Array, normals?: Float32Array|null, uvs?: Float32Array|null, colors?: Float32Array|null, indices: Uint32Array, material?: { name?: string, color?: number[], texture?: number|null, doubleSided?: boolean, extras?: object } }[], images?: { mimeType: string, bytes: Uint8Array }[], extras?: object, generator?: string }} scene
 */
export function writeGlb(scene) {
  const chunks = [];
  let length = 0;
  const bufferViews = [];
  const accessors = [];
  const push = (bytes, target) => {
    const pad = (4 - (length % 4)) % 4;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      length += pad;
    }
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.byteLength, ...(target ? { target } : {}) });
    chunks.push(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    length += bytes.byteLength;
    return bufferViews.length - 1;
  };
  const accessor = (array, type, componentType, target, withBounds) => {
    const size = COMPONENTS[type];
    const view = push(array, target);
    const acc = { bufferView: view, componentType, count: array.length / size, type };
    if (withBounds) {
      const min = Array(size).fill(Infinity);
      const max = Array(size).fill(-Infinity);
      for (let i = 0; i < array.length; i++) {
        const c = i % size;
        if (array[i] < min[c]) min[c] = array[i];
        if (array[i] > max[c]) max[c] = array[i];
      }
      acc.min = min.map(v => (Number.isFinite(v) ? v : 0));
      acc.max = max.map(v => (Number.isFinite(v) ? v : 0));
    }
    accessors.push(acc);
    return accessors.length - 1;
  };

  const images = (scene.images ?? []).map(img => ({ bufferView: push(img.bytes), mimeType: img.mimeType }));
  const materials = [];
  const meshes = [];
  const nodes = [];
  const skinned = !!scene.skeleton;
  for (const m of scene.meshes) {
    const attributes = { POSITION: accessor(Float32Array.from(m.positions), 'VEC3', 5126, 34962, true) };
    if (skinned && m.joints && m.weights) {
      attributes.JOINTS_0 = accessor(Uint16Array.from(m.joints), 'VEC4', 5123, 34962);
      attributes.WEIGHTS_0 = accessor(Float32Array.from(m.weights), 'VEC4', 5126, 34962);
    }
    if (m.normals) attributes.NORMAL = accessor(Float32Array.from(m.normals), 'VEC3', 5126, 34962);
    if (m.uvs) attributes.TEXCOORD_0 = accessor(Float32Array.from(m.uvs), 'VEC2', 5126, 34962);
    if (m.colors) attributes.COLOR_0 = accessor(Float32Array.from(m.colors), 'VEC4', 5126, 34962);
    const indices = accessor(Uint32Array.from(m.indices), 'SCALAR', 5125, 34963);
    const mat = m.material ?? {};
    const pbr = { baseColorFactor: mat.color ?? [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 };
    if (mat.texture !== undefined && mat.texture !== null) pbr.baseColorTexture = { index: mat.texture };
    materials.push({ ...(mat.name ? { name: mat.name } : {}), pbrMetallicRoughness: pbr, doubleSided: mat.doubleSided ?? true, ...(mat.extras ? { extras: mat.extras } : {}) });
    meshes.push({ ...(m.name ? { name: m.name } : {}), primitives: [{ attributes, indices, material: materials.length - 1, mode: 4 }] });
    nodes.push({ ...(m.name ? { name: m.name } : {}), mesh: meshes.length - 1, ...(skinned && m.joints ? { skin: 0 } : {}) });
  }
  // a skeleton: joint nodes after the meshes, and one skin whose inverse binds undo each joint's rest (rigid) transform
  let skins;
  const roots = nodes.map((_, i) => i);
  if (skinned) {
    const joints = scene.skeleton.joints;
    const base = nodes.length;
    const world = [];
    joints.forEach((j, i) => {
      const q = j.rotation ?? [0, 0, 0, 1];
      const local = compose(j.translation ?? [0, 0, 0], q, [1, 1, 1]);
      world[i] = j.parent >= 0 ? multiply(world[j.parent], local) : local;
      nodes.push({ name: j.name, translation: j.translation ?? [0, 0, 0], ...(j.rotation ? { rotation: j.rotation } : {}), children: [] });
      if (j.parent >= 0) nodes[base + j.parent].children.push(base + i);
      else roots.push(base + i);
    });
    for (const n of nodes) if (n.children && !n.children.length) delete n.children;
    const ibm = new Float32Array(joints.length * 16);
    world.forEach((w, i) => {
      // rigid inverse: Rᵀ and −Rᵀ·t
      const inv = new Float64Array(16);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) inv[c * 4 + r] = w[r * 4 + c];
      for (let r = 0; r < 3; r++) inv[12 + r] = -(inv[r] * w[12] + inv[4 + r] * w[13] + inv[8 + r] * w[14]);
      inv[15] = 1;
      ibm.set(inv, i * 16);
    });
    skins = [{ joints: joints.map((_, i) => base + i), inverseBindMatrices: accessor(ibm, 'MAT4', 5126) }];
  }

  const json = {
    asset: { version: '2.0', generator: scene.generator ?? 'Atelier' },
    scene: 0,
    scenes: [{ nodes: roots }],
    nodes,
    meshes,
    ...(skins ? { skins } : {}),
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: length }],
    ...(images.length ? { images, textures: images.map((_, i) => ({ source: i })), samplers: [{}] } : {}),
    ...(scene.extras ? { extras: scene.extras } : {}),
  };
  if (images.length) json.textures = images.map((_, i) => ({ source: i, sampler: 0 }));

  let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (length % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + length + binPad;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, GLB_MAGIC, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length + jsonPad, true);
  dv.setUint32(16, CHUNK_JSON, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  let at = 20 + jsonBytes.length + jsonPad;
  dv.setUint32(at, length + binPad, true);
  dv.setUint32(at + 4, CHUNK_BIN, true);
  at += 8;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
