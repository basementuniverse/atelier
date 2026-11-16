import type { Mesh } from './gltf.js';

export type Shape = {
  type: 'box' | 'cylinder' | 'sphere';
  position: number[];
  size: number[];
  rotation?: number[];
  colour?: string;
  name?: string;
};

export type TextureView = { pitch: number; yaw: number; scale: number; origin: { x: number; y: number }; width: number; height: number };

export declare function shapeMatrix(shape: Shape): Float64Array;
export declare function primitiveMeshes(shapes: Shape[], texture?: TextureView): Omit<Mesh, 'node'>[];
export declare function bleedTexture<T extends { width: number; height: number; data: Uint8Array | Uint8ClampedArray }>(img: T, threshold?: number): T;
