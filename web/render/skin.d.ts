import type { Gltf, Material, SceneImage } from './gltf.js';

export type RigNode = { name: string; parent: number; t: number[]; q: number[]; s: number[]; mesh?: number; skin?: number };
export type RigMesh = {
  name: string;
  node: number;
  skin: number;
  positions: Float32Array;
  normals: Float32Array | null;
  uvs: Float32Array | null;
  colors: Float32Array | null;
  joints: Uint16Array | null;
  weights: Float32Array | null;
  indices: Uint32Array;
  material: Material;
};
export type Rig = {
  gltf: Gltf;
  nodes: RigNode[];
  order: number[];
  skins: { joints: number[]; ibm: Float64Array[] }[];
  meshes: RigMesh[];
  images: SceneImage[];
  warnings: string[];
};
export type PosedMesh = Omit<RigMesh, 'skin' | 'joints' | 'weights'>;

export declare function invert(m: ArrayLike<number>): Float64Array;
export declare function loadRig(input: Uint8Array | ArrayBuffer | Gltf): Rig;
export declare function restLocal(node: RigNode): Float64Array;
export declare function nodeWorlds(rig: Rig, opts?: { local?: Record<number, { t?: number[]; q?: number[] }>; world?: Record<number, Float64Array> }): Float64Array[];
export declare function posedMeshes(rig: Rig, worlds: ArrayLike<number>[]): PosedMesh[];
export declare function nodePositions(worlds: ArrayLike<number>[]): number[][];
