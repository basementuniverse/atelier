import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { orthographic, perspective, projectOffset, viewCamera, fitScale } from '../web/render/camera.js';
import { COMPASS_16, YAW_32, defaultMirror, facingOfYaw, mirrorOf, nearestCompass, resolveDirections, yawOf } from '../src/core/directions.js';
import { pitchOf, projectMove } from '../src/core/view.js';
import { StyleGuide } from '../src/core/schema.js';
import { MOTION_TEMPLATES, humanoid, motionJoints, fitRest } from '../src/core/skeleton.js';

const close = (a: ArrayLike<number>, b: ArrayLike<number>, eps = 1e-9) => {
  expect(a.length).toBe(b.length);
  for (let i = 0; i < a.length; i++) expect(Math.abs(a[i] - b[i])).toBeLessThan(eps);
};

describe('the view (camera.js, core/view.ts)', () => {
  it('builds the same projection matrices as three.js', () => {
    close(orthographic(-3, 5, 4, -2, 0.5, 40), new THREE.Matrix4().makeOrthographic(-3, 5, 4, -2, 0.5, 40).elements);
    close(perspective(-0.3, 0.5, 0.4, -0.2, 0.5, 40), new THREE.Matrix4().makePerspective(-0.3, 0.5, 0.4, -0.2, 0.5, 40).elements);
  });

  it('puts the camera where three.js would: looking down at the pitch, the figure turned by its yaw', () => {
    for (const [pitch, yaw] of [[0, 0], [30, 0], [50, 90], [35, -45], [12.5, 168.75]]) {
      const cam = viewCamera({ pitch, yaw, width: 100, height: 80, scale: 10, origin: { x: 50, y: 60 }, radius: 3 });
      // three: the model turned by yaw, the camera lifted by pitch and looking at the origin
      const camera = new THREE.OrthographicCamera(cam.projection[12], 1, 1, -1);
      const p = (pitch * Math.PI) / 180;
      camera.position.set(0, Math.sin(p) * cam.distance, Math.cos(p) * cam.distance);
      camera.up.set(0, 1, 0);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      const model = new THREE.Matrix4().makeRotationY((yaw * Math.PI) / 180);
      const view = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, model);
      close(cam.view, view.elements, 1e-9);
    }
  });

  it('lands the world origin on the origin pixel, and keeps sizes at the target the same in perspective', () => {
    for (const mode of ['orthographic', 'perspective'] as const) {
      const cam = viewCamera({ pitch: 30, yaw: 0, mode, fov: 40, width: 64, height: 64, scale: 8, origin: { x: 32.5, y: 60 }, radius: 4 });
      const o = cam.project([0, 0, 0]);
      expect(o.x).toBeCloseTo(32.5, 9);
      expect(o.y).toBeCloseTo(60, 9);
      // one unit along x at the target is `scale` px either way
      expect(cam.project([1, 0, 0]).x - o.x).toBeCloseTo(8, 6);
    }
  });

  it("is §6.6's skeleton projection for a move along the figure's front", () => {
    for (const d of ['s', 'sw', 'w', 'nw', 'n', 'ne', 'e', 'se']) {
      for (const pitch of [0, 30, 50]) {
        const yaw = yawOf(d)!;
        const general = projectOffset(pitch, yaw, [0, -4, 7]);
        const exact = projectMove(pitch, facingOfYaw(yaw), 7, 4);
        expect(general.x).toBeCloseTo(exact.x, 9);
        expect(general.y).toBeCloseTo(exact.y, 9);
      }
    }
  });

  it('fits one scale for every view, the origin fixed', () => {
    // a 2 × 1 × 1 box standing on the ground
    const pts = [];
    for (const x of [-1, 1]) for (const y of [0, 1]) for (const z of [-0.5, 0.5]) pts.push(x, y, z);
    const s = fitScale(pts, [{ pitch: 0, yaw: 0 }, { pitch: 0, yaw: 90 }], { width: 100, height: 100, origin: { x: 50, y: 90 }, fill: 1 });
    // widest from the front: 1 unit each side of 50 px
    expect(s).toBeCloseTo(50, 9);
  });
});

describe('directions and yaw', () => {
  it('names yaws on the compass, by yNNN, and the providers\' way', () => {
    expect([yawOf('s'), yawOf('se'), yawOf('e'), yawOf('n'), yawOf('w'), yawOf('sw')]).toEqual([0, 45, 90, 180, -90, -45]);
    expect([yawOf('ssw'), yawOf('ene'), yawOf('right'), yawOf('south-east'), yawOf('default')]).toEqual([-22.5, 112.5, 90, 45, undefined]);
    expect(YAW_32.slice(0, 4)).toEqual(['y000', 'y011', 'y023', 'y034']);
    expect([yawOf('y011'), yawOf('y023'), yawOf('y090'), yawOf('y270'), yawOf('y349')]).toEqual([11.25, 22.5, 90, -90, -11.25]);
    expect(yawOf('y100')).toBe(100);
    expect(COMPASS_16).toHaveLength(16);
    expect(resolveDirections('compass-16')).toEqual(COMPASS_16);
    expect(resolveDirections('yaw-32')).toHaveLength(32);
    expect(resolveDirections('compass-8')).toEqual(resolveDirections('8'));
  });

  it("mirrors yaw θ to −θ, the same as before for the old presets", () => {
    expect(defaultMirror(resolveDirections('8'))).toEqual({ ne: 'nw', e: 'w', se: 'sw' });
    expect(defaultMirror(resolveDirections('4'))).toEqual({ e: 'w' });
    expect(defaultMirror(resolveDirections('side'))).toEqual({ right: 'left' });
    expect(defaultMirror(['default'])).toEqual({});
    const m16 = defaultMirror(COMPASS_16);
    expect(Object.keys(m16)).toHaveLength(7);
    expect(m16.ene).toBe('wnw');
    const m32 = defaultMirror(YAW_32);
    expect(Object.keys(m32)).toHaveLength(15);
    expect(m32.y090).toBe('y270');
    expect(m32.y011).toBe('y349');
    expect(mirrorOf('s', COMPASS_16)).toBeUndefined();
  });

  it('finds the nearest of the 8 provider directions', () => {
    expect(nearestCompass('ssw')).toMatch(/^south/);
    expect(nearestCompass('y079')).toBe('east');
    expect(nearestCompass('default')).toBeUndefined();
  });

  it('takes the pitch from style.view, else from the projection as §6.6 always has', () => {
    expect(pitchOf(StyleGuide.parse({ name: 'x' }))).toBe(30);
    expect(pitchOf(StyleGuide.parse({ name: 'x', projection: 'side' }))).toBe(0);
    expect(pitchOf(StyleGuide.parse({ name: 'x', projection: 'top-down' }))).toBe(50);
    expect(pitchOf(StyleGuide.parse({ name: 'x', view: { pitch: 41 } }))).toBe(41);
  });
});

describe('skeleton projection through the view (regression)', () => {
  // made by Phase 3's skeleton.ts (git 9238384), before projection became a call into core/view.ts
  const fixture = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'phase3-joints.json'), 'utf8')) as Record<string, Record<string, [number, number]>[]>;

  it('retargets the walk template to the same joints in 8 directions at 3 pitches', () => {
    const box = { left: 20, top: 8, right: 43, bottom: 60 };
    const skeleton = humanoid('humanoid');
    let compared = 0;
    for (const [key, frames] of Object.entries(fixture)) {
      const [template, direction, pitch] = key.split('/');
      const rest = fitRest(box, direction, Number(pitch));
      const now = motionJoints(skeleton, MOTION_TEMPLATES[template as 'walk-8' | 'run-6'](), rest, { pitch: Number(pitch), direction });
      expect(now).toHaveLength(frames.length);
      for (const [i, joints] of frames.entries()) {
        for (const [label, [x, y]] of Object.entries(joints)) {
          expect(Math.abs(now[i][label].x - x)).toBeLessThan(2e-5);
          expect(Math.abs(now[i][label].y - y)).toBeLessThan(2e-5);
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(3000);
  });
});
