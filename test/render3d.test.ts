import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadScene, parseGlb, writeGlb } from '../web/render/gltf.js';
import { groundScene, render, scenePoints } from '../web/render/raster.js';
import { viewCamera } from '../web/render/camera.js';
import { primitiveMeshes } from '../web/render/primitives.js';
import { encode, blank } from '../src/image/raw.js';
import { fillRect } from './helpers.js';

/** A test model: a grey 2 × 1 × 1 block with a red box on its front (+z), a blue one on its back and a chimney on its left */
export function houseMeshes() {
  return primitiveMeshes([
    { type: 'box', position: [0, 0.5, 0], size: [2, 1, 1], colour: '#808080' },
    { type: 'box', position: [0, 0.4, 0.6], size: [0.8, 0.6, 0.2], colour: '#e02020' },
    { type: 'box', position: [0, 0.4, -0.6], size: [0.8, 0.6, 0.2], colour: '#2040e0' },
    { type: 'box', position: [-0.7, 1.4, 0], size: [0.3, 0.8, 0.3], colour: '#30a030' },
  ]);
}

export function houseGlb(): Uint8Array {
  return writeGlb({ meshes: houseMeshes() });
}

const hash = (data: ArrayLike<number>) => crypto.createHash('sha256').update(Buffer.from(Uint8Array.from(data))).digest('hex');
const at = (img: { width: number; data: ArrayLike<number> }, x: number, y: number) => Array.from({ length: 4 }, (_, c) => img.data[(y * img.width + x) * 4 + c]);

describe('GLB reading and writing (gltf.js)', () => {
  it('round-trips meshes, normals, UVs, colours, materials and images', async () => {
    const tex = await encode((() => {
      const t = blank(4, 4);
      fillRect(t, 0, 0, 4, 4, [10, 200, 30]);
      return t;
    })());
    const glb = writeGlb({
      meshes: [
        {
          name: 'quad',
          positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          uvs: [0, 1, 1, 1, 1, 0, 0, 0],
          colors: [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 1],
          indices: [0, 1, 2, 0, 2, 3],
          material: { name: 'm', color: [0.5, 0.5, 0.5, 1], texture: 0, extras: { part: 3 } },
        },
      ],
      images: [{ mimeType: 'image/png', bytes: tex }],
    });
    const { json } = parseGlb(glb);
    expect(json.asset.version).toBe('2.0');
    const scene = loadScene(glb);
    expect(scene.meshes).toHaveLength(1);
    const m = scene.meshes[0];
    expect(m.name).toBe('quad');
    expect(Array.from(m.positions)).toEqual([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
    expect(Array.from(m.indices)).toEqual([0, 1, 2, 0, 2, 3]);
    expect(Array.from(m.uvs!)).toEqual([0, 1, 1, 1, 1, 0, 0, 0]);
    expect(m.colors![4]).toBe(0);
    expect(m.material.color).toEqual([0.5, 0.5, 0.5, 1]);
    expect(m.material.texture).toBe(0);
    expect(m.material.extras).toEqual({ part: 3 });
    expect(Buffer.from(scene.images[0]!.bytes).equals(tex)).toBe(true);
  });

  it('applies node transforms, and refuses compressed meshes plainly', () => {
    const glb = writeGlb({ meshes: [{ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }] });
    const gltf = parseGlb(glb);
    gltf.json.nodes[0].translation = [10, 0, 0];
    gltf.json.nodes[0].scale = [2, 2, 2];
    const scene = loadScene(gltf);
    expect(Array.from(scene.meshes[0].positions)).toEqual([10, 0, 0, 12, 0, 0, 10, 2, 0]);
    gltf.json.extensionsRequired = ['KHR_draco_mesh_compression'];
    const bytes = writeGlb({ meshes: [{ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }] });
    const tampered = parseGlb(bytes);
    tampered.json.extensionsRequired = ['KHR_draco_mesh_compression'];
    const json = new TextEncoder().encode(JSON.stringify(tampered.json).padEnd(Math.ceil(JSON.stringify(tampered.json).length / 4) * 4, ' '));
    const out = new Uint8Array(12 + 8 + json.length + 8 + tampered.bin!.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, out.length, true);
    dv.setUint32(12, json.length, true);
    dv.setUint32(16, 0x4e4f534a, true);
    out.set(json, 20);
    dv.setUint32(20 + json.length, tampered.bin!.length, true);
    dv.setUint32(24 + json.length, 0x004e4942, true);
    out.set(tampered.bin!, 28 + json.length);
    expect(() => loadScene(out)).toThrow(/KHR_draco_mesh_compression/);
  });
});

describe('the renderer (raster.js)', () => {
  const unitCube = () => {
    const scene = loadScene(writeGlb({ meshes: primitiveMeshes([{ type: 'box', position: [0, 0.5, 0], size: [1, 1, 1], colour: '#ff0000' }]) }));
    groundScene(scene);
    return scene;
  };

  it('covers exactly the pixels a cube projects to, seen square on', () => {
    const scene = unitCube();
    const cam = viewCamera({ pitch: 0, yaw: 0, width: 40, height: 40, scale: 20, origin: { x: 20, y: 30 } });
    const { mask, colour } = render(scene, cam, { passes: ['mask', 'colour'] });
    let covered = 0;
    for (let i = 0; i < 40 * 40; i++) if (mask!.data[i * 4 + 3] === 255) covered++;
    expect(covered).toBe(20 * 20);
    expect(at(mask!, 10, 10)[3]).toBe(255);
    expect(at(mask!, 9, 10)[3]).toBe(0);
    expect(at(mask!, 29, 29)[3]).toBe(255);
    expect(at(mask!, 30, 29)[3]).toBe(0);
    expect(at(colour!, 20, 20)).toEqual([255, 0, 0, 255]);
  });

  it('agrees with three.js on where the corners land, at any view', () => {
    const scene = unitCube();
    for (const [pitch, yaw] of [[30, 45], [50, -20], [10, 160]]) {
      const cam = viewCamera({ pitch, yaw, width: 64, height: 64, scale: 16, origin: { x: 32, y: 48 }, radius: 2 });
      const three = new THREE.Matrix4().fromArray(Array.from(cam.viewProjection));
      for (const p of [[0.5, 1, 0.5], [-0.5, 0, -0.5]]) {
        const v = new THREE.Vector3(...p).applyMatrix4(three);
        const ours = cam.project(p);
        expect(ours.x).toBeCloseTo(((v.x + 1) / 2) * 64, 9);
        expect(ours.y).toBeCloseTo(((1 - v.y) / 2) * 64, 9);
      }
    }
  });

  it('is deterministic: the same model and view give the same bytes', () => {
    const scene = loadScene(houseGlb());
    groundScene(scene);
    const cam = viewCamera({ pitch: 35, yaw: 30, width: 96, height: 96, scale: 24, origin: { x: 48, y: 80 }, radius: 3 });
    const a = render(scene, cam, { passes: ['colour', 'lit', 'depth', 'normals', 'mask', 'parts'], supersample: 2 });
    const b = render(scene, cam, { passes: ['colour', 'lit', 'depth', 'normals', 'mask', 'parts'], supersample: 2 });
    for (const pass of ['colour', 'lit', 'depth', 'normals', 'mask', 'parts'] as const) expect(hash(a[pass]!.data)).toBe(hash(b[pass]!.data));
  });

  it('shades the passes the way the rest of Atelier reads them', () => {
    const scene = unitCube();
    const cam = viewCamera({ pitch: 40, yaw: 0, width: 48, height: 48, scale: 20, origin: { x: 24, y: 40 }, radius: 2 });
    const r = render(scene, cam, { passes: ['normals', 'depth'] });
    // the top face looks up (green high), the front face at the viewer (blue high)
    let top = [0, 0, 0, 0], front = [0, 0, 0, 0];
    const topY = Math.round(cam.project([0, 1, 0]).y);
    const frontY = Math.round(cam.project([0, 0.3, 0.5]).y);
    top = at(r.normals!, 24, topY);
    front = at(r.normals!, 24, frontY);
    expect(top[1]).toBeGreaterThan(front[1]);
    expect(front[2]).toBeGreaterThan(200);
    // depth: the front's bottom edge is nearer (lighter) than the top's back edge
    const near = at(r.depth!, 24, Math.round(cam.project([0, 0.05, 0.5]).y) - 1)[0];
    const far = at(r.depth!, 24, Math.round(cam.project([0, 1, -0.45]).y) + 1)[0];
    expect(near).toBeGreaterThan(far);
    // outside the model the normal map is flat and transparent, as normals/ is
    expect(at(r.normals!, 0, 0)).toEqual([128, 128, 255, 0]);
  });

  it('supersamples edges into partial coverage, and stays hard at 1', () => {
    const scene = unitCube();
    const cam = viewCamera({ pitch: 0, yaw: 30, width: 40, height: 40, scale: 18, origin: { x: 20, y: 32 }, radius: 2 });
    const soft = render(scene, cam, { passes: ['colour'], supersample: 3 }).colour!;
    const hard = render(scene, cam, { passes: ['colour'], supersample: 1 }).colour!;
    const alphas = (img: typeof soft) => new Set(Array.from({ length: 1600 }, (_, i) => img.data[i * 4 + 3]));
    expect([...alphas(hard)].sort()).toEqual([0, 255]);
    expect(alphas(soft).size).toBeGreaterThan(2);
  });

  it('samples textures through UVs', () => {
    // 8 × 8 in quadrants: red, green / blue, yellow
    const tex = { width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) };
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const q = (y < 4 ? 0 : 2) + (x < 4 ? 0 : 1);
      tex.data.set([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]][q], (y * 8 + x) * 4);
    }
    const quad = {
      name: 'q', node: 0, normals: null, colors: null,
      positions: Float32Array.from([-1, 0, 0, 1, 0, 0, 1, 2, 0, -1, 2, 0]),
      uvs: Float32Array.from([0, 1, 1, 1, 1, 0, 0, 0]),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
      material: { color: [1, 1, 1, 1], texture: 0, texCoord: 0, alphaMode: 'OPAQUE', alphaCutoff: 0.5, doubleSided: true, extras: {} },
    };
    const cam = viewCamera({ pitch: 0, yaw: 0, width: 40, height: 40, scale: 10, origin: { x: 20, y: 30 } });
    const c = render({ meshes: [quad] }, cam, { passes: ['colour'], textures: [tex] }).colour!;
    // top-left of the quad is the texture's top-left texel (v = 0 at the top)
    expect(at(c, 11, 11).slice(0, 3)).toEqual([255, 0, 0]);
    expect(at(c, 28, 28).slice(0, 3)).toEqual([255, 255, 0]);
  });

  it('sets a model on the ground with its footprint centred', () => {
    const scene = loadScene(writeGlb({ meshes: primitiveMeshes([{ type: 'box', position: [5, 3, -2], size: [2, 2, 2] }]) }));
    const { size } = groundScene(scene);
    expect(size).toEqual([2, 2, 2]);
    const pts = scenePoints(scene);
    let minY = Infinity, sumX = 0;
    for (let i = 0; i < pts.length; i += 3) {
      minY = Math.min(minY, pts[i + 1]);
      sumX += pts[i];
    }
    expect(minY).toBeCloseTo(0, 6);
    expect(sumX / (pts.length / 3)).toBeCloseTo(0, 6);
  });
});

describe('primitives (the box editor)', () => {
  it('maps the faces the source saw onto it, and marks the rest unseen', () => {
    const texture = { pitch: 30, yaw: 0, scale: 20, origin: { x: 32, y: 56 }, width: 64, height: 64 };
    const meshes = primitiveMeshes([{ type: 'box', position: [0, 0.5, 0], size: [1, 1, 1], colour: '#336699' }], texture);
    const seen = meshes.find(m => !m.material.extras.unseen)!;
    const unseen = meshes.find(m => m.material.extras.unseen)!;
    // front and top were visible; back, bottom and sides weren't (sides are edge-on at yaw 0)
    expect(seen.indices.length / 6).toBe(2);
    expect(unseen.indices.length / 6).toBe(4);
    expect(unseen.material.color.slice(0, 3).map(v => Math.round(v * 255))).toEqual([0x33, 0x66, 0x99]);
    // a front corner's UV is where it projects in the source
    const cam = viewCamera({ ...texture });
    for (let i = 0; i < seen.positions.length / 3; i++) {
      const p = cam.project([seen.positions[i * 3], seen.positions[i * 3 + 1], seen.positions[i * 3 + 2]]);
      expect(seen.uvs![i * 2]).toBeCloseTo(p.x / 64, 6);
      expect(seen.uvs![i * 2 + 1]).toBeCloseTo(p.y / 64, 6);
    }
  });
});
