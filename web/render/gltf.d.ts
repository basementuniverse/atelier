export type Material = {
  name?: string;
  color: number[];
  /** index into the scene's images */
  texture: number | null;
  texCoord: number;
  alphaMode: 'OPAQUE' | 'MASK' | 'BLEND' | string;
  alphaCutoff: number;
  doubleSided: boolean;
  extras: Record<string, unknown>;
};

export type Mesh = {
  name: string;
  node: number;
  positions: Float32Array;
  normals: Float32Array | null;
  uvs: Float32Array | null;
  colors: Float32Array | null;
  indices: Uint32Array;
  material: Material;
};

export type SceneImage = { mimeType: string; bytes: Uint8Array } | null;

export type Scene = {
  meshes: Mesh[];
  images: SceneImage[];
  warnings: string[];
  bounds: { min: number[]; max: number[] };
  /** set by groundScene: how far the file's own coordinates moved to stand on the ground */
  offset?: number[];
};

export type Gltf = { json: any; bin: Uint8Array | null };

export declare function parseGlb(input: Uint8Array | ArrayBuffer): Gltf;
export declare function viewBytes(gltf: Gltf, index: number): Uint8Array;
export declare function readAccessor(
  gltf: Gltf,
  index: number,
  opts?: { float?: boolean }
): { data: Float32Array | Uint32Array; size: number; count: number; min?: number[]; max?: number[] };
export declare function loadScene(input: Uint8Array | ArrayBuffer | Gltf): Scene;
export declare function boundsOf(meshes: Mesh[]): { min: number[]; max: number[] };

export type WriteMesh = {
  name?: string;
  positions: ArrayLike<number>;
  normals?: ArrayLike<number> | null;
  uvs?: ArrayLike<number> | null;
  colors?: ArrayLike<number> | null;
  indices: ArrayLike<number>;
  material?: { name?: string; color?: number[]; texture?: number | null; doubleSided?: boolean; extras?: Record<string, unknown> };
  /** with a skeleton: four joint indices and weights a vertex */
  joints?: ArrayLike<number>;
  weights?: ArrayLike<number>;
};

export declare function writeGlb(scene: {
  meshes: WriteMesh[];
  images?: { mimeType: string; bytes: Uint8Array }[];
  extras?: Record<string, unknown>;
  generator?: string;
  /** joints (parents first) for one skin over the meshes that have joints and weights */
  skeleton?: { joints: { name: string; parent: number; translation?: number[]; rotation?: number[] }[] };
}): Uint8Array;
