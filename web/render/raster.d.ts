import type { Camera } from './camera.js';
import type { Scene } from './gltf.js';

export type Pass = 'colour' | 'lit' | 'depth' | 'normals' | 'mask' | 'parts';
export declare const PASSES: Pass[];

export type Texture = { width: number; height: number; data: Uint8Array | Uint8ClampedArray };
export type PassImage = { width: number; height: number; data: Uint8ClampedArray };

export type RenderOptions = {
  passes?: Pass[];
  textures?: (Texture | null)[];
  model?: ArrayLike<number>;
  supersample?: number;
  light?: { direction?: number[]; ambient?: number };
  /** also return each pixel's texture coordinates (Phase 14: painting a render onto the texture) */
  uvs?: boolean;
};

/** uvs: u, v per pixel, NaN off the model */
export type RenderResult = Partial<Record<Pass, PassImage>> & { partIds?: Int32Array; uvs?: Float32Array };

export declare function partColour(i: number): [number, number, number];
export declare function frontMatrix(yaw?: number): Float64Array;
export declare function render(scene: Pick<Scene, 'meshes'>, camera: Camera, opts?: RenderOptions): RenderResult;
export declare function scenePoints(scene: Pick<Scene, 'meshes'>, model?: ArrayLike<number>): Float64Array;
export declare function groundScene(scene: Pick<Scene, 'meshes'> & { bounds?: Scene['bounds']; offset?: number[] }): { radius: number; size: number[] };
