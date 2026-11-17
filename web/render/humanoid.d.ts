import type { Quat, V3 } from './quat.js';
import type { Mesh } from './gltf.js';

export type Body = { offsets: Record<string, V3>; tips: Record<string, V3> };
export type Fk = { pos: Record<string, V3>; rot: Record<string, Quat> };

export declare const BONES: [string, string | null][];
export declare const BONE_NAMES: string[];
export declare const PARENT: Record<string, string | null>;
export declare const REQUIRED: string[];
export declare function mirrorName(bone: string): string;
export declare function defaultBody(hipHeight?: number): Body;
export declare const STAND: Record<string, Quat>;
export declare function fk(body: Body, rotations?: Record<string, Quat>, hips?: V3): Fk;
export declare function boneEnd(body: Body, f: Fk, bone: string): V3;
export declare function keypoints3d(body: Body, f: Fk): Record<string, V3>;
export declare function mannequinMeshes(body: Body, f: Fk): Omit<Mesh, 'node'>[];
