export type Mat4 = Float64Array;
export type Vec3 = [number, number, number] | number[];

export declare const DEG: number;
export declare function multiply(a: ArrayLike<number>, b: ArrayLike<number>): Mat4;
export declare function identity(): Mat4;
export declare function rotationX(rad: number): Mat4;
export declare function rotationY(rad: number): Mat4;
export declare function translation(x: number, y: number, z: number): Mat4;
export declare function scaling(x: number, y: number, z: number): Mat4;
export declare function compose(t: ArrayLike<number>, q: ArrayLike<number>, s: ArrayLike<number>): Mat4;
export declare function orthographic(left: number, right: number, top: number, bottom: number, near: number, far: number): Mat4;
export declare function perspective(left: number, right: number, top: number, bottom: number, near: number, far: number): Mat4;
export declare function transformPoint(m: ArrayLike<number>, p: ArrayLike<number>): [number, number, number, number];
export declare function transformDirection(m: ArrayLike<number>, d: ArrayLike<number>): [number, number, number];
export declare function viewRotation(pitch: number, yaw: number): Mat4;
export declare function projectOffset(pitch: number, yaw: number, v: ArrayLike<number>): { x: number; y: number };

export type CameraMode = 'orthographic' | 'perspective';

export type CameraOptions = {
  pitch: number;
  yaw?: number;
  mode?: CameraMode;
  fov?: number;
  width: number;
  height: number;
  scale: number;
  origin: { x: number; y: number };
  radius?: number;
};

export type Camera = Required<Omit<CameraOptions, 'radius'>> & {
  distance: number;
  near: number;
  far: number;
  rotation: Mat4;
  view: Mat4;
  projection: Mat4;
  viewProjection: Mat4;
  project(p: ArrayLike<number>): { x: number; y: number; depth: number; w: number };
};

export declare function viewCamera(o: CameraOptions): Camera;
export declare function fitScale(
  points: ArrayLike<number>,
  views: { pitch: number; yaw: number }[],
  frame: { width: number; height: number; origin: { x: number; y: number }; fill?: number }
): number;
