/**
 * Plays a character exported by Atelier's export_cutout: its parts, on bones,
 * moved by MultiAnimation from @basementuniverse/animation.
 *
 *   import { MultiAnimation } from '@basementuniverse/animation';
 *   import { CutoutSprite } from './art/exports/cutout-runtime.js';
 *
 *   const hero = new CutoutSprite(ContentManager.get('hero-cutout'), name => ContentManager.get(name), MultiAnimation);
 *   hero.direction = 'w';
 *   hero.play('walk');
 *   // each frame
 *   hero.update(dt);
 *   hero.draw(context, { x: 100, y: 100 }, 2);
 *
 * Positions are relative to the sprite's origin, as they are for `sprite`.
 */
export class CutoutSprite {
  /**
   * @param rig the `<id>-cutout` content item
   * @param image looks up a part's image by name
   * @param MultiAnimation the class from @basementuniverse/animation
   */
  constructor(rig, image, MultiAnimation) {
    this.rig = rig;
    this.image = image;
    this.MultiAnimation = MultiAnimation;
    this.animationName = undefined;
    this.motion = undefined;
    this.time = 0;
    this.finished = false;
    this._direction = Object.keys(rig.directions)[0];
  }

  get direction() {
    return this._direction;
  }

  /** Turning keeps the motion's place, so a walk carries on through a turn */
  set direction(value) {
    if (value === this._direction || !this.rig.directions[value]) return;
    this._direction = value;
    if (this.animationName) this.start(this.animationName);
  }

  get animations() {
    return Object.keys(this.rig.animations);
  }

  /** The direction a flipped one plays */
  get source() {
    return this.rig.directions[this._direction].mirror ?? this._direction;
  }

  /** Play an animation from its start; with no name, go back to the rest pose */
  play(name) {
    this.time = 0;
    this.finished = false;
    if (!name) {
      this.animationName = this.motion = undefined;
      return;
    }
    if (!this.rig.animations[name]) throw new Error(`No cut-out animation "${name}"`);
    this.start(name);
  }

  start(name) {
    this.animationName = name;
    this.motion = new this.MultiAnimation(this.rig.animations[name].directions[this.source]);
    this.motion.progress = this.progress;
    this.motion.update(0);
  }

  /** How far through the animation it is, 0 to 1 */
  get progress() {
    const animation = this.rig.animations[this.animationName];
    if (!animation) return 0;
    const t = this.time / animation.duration;
    return animation.mode === 'repeat' ? t % 1 : Math.min(1, t);
  }

  update(dt) {
    if (!this.motion || this.finished) return;
    const animation = this.rig.animations[this.animationName];
    this.time += dt;
    this.motion.update(dt);
    if (animation.mode !== 'repeat' && this.time >= animation.duration) {
      this.finished = true;
      if (animation.mode === 'play-once-and-reset') this.play();
    }
  }

  /**
   * A named point (export_cutout { points }) now: where it is
   * relative to the sprite's origin, in sprite pixels, and which way its bone points (radians), with a
   * flipped direction's flip applied. Undefined if the rig has no such point.
   */
  getAttachmentPoint(name) {
    const values = this.motion?.current;
    const rest = this.rig.directions[this.source]?.points?.[name];
    const key = `point:${name}`;
    let p;
    if (values && values[`${key}.x`] !== undefined) p = { x: values[`${key}.x`], y: values[`${key}.y`], rotation: values[`${key}.rotation`] };
    else if (rest) p = { ...rest };
    else return undefined;
    // a flip turns about the middle of the origin's pixel column (draw's translate(-1, 0) then scale(-1, 1))
    return this.source !== this._direction ? { x: 1 - p.x, y: p.y, rotation: Math.PI - p.rotation } : p;
  }

  /** Where a part's bone is now, relative to the sprite's origin */
  bone(part, values) {
    if (!values) return { x: part.joint.x, y: part.joint.y, rotation: part.angle, scale: 1 };
    return { x: values[`${part.bone}.x`], y: values[`${part.bone}.y`], rotation: values[`${part.bone}.rotation`], scale: values[`${part.bone}.scale`] };
  }

  /**
   * The parts' normal maps (export_cutout with normals), drawn where draw() puts the parts, each turned
   * as its part is: a normal on a part that's rotated points the other way on screen, so each part's
   * normals are rotated (and a flipped direction's mirrored) before drawing. Draw into the game's
   * normal buffer, cleared to (128, 128, 255). `normals` looks a part's normal image up by name.
   */
  drawNormals(context, position = { x: 0, y: 0 }, scale = 1, normals = this.image) {
    this.draw(context, position, scale, (part, at, flipped) => (part.normals ? this.turnedNormals(normals(part.normals), part.normals, at.rotation - part.angle, flipped) : null));
  }

  /** A normal image with its vectors turned by an on-screen rotation (and mirrored), cached by a 64th of a turn */
  turnedNormals(image, name, rotation, flipped) {
    if (!image) return null;
    const steps = 64;
    const step = ((Math.round((rotation / (Math.PI * 2)) * steps) % steps) + steps) % steps;
    const key = `${name}|${step}|${flipped ? 1 : 0}`;
    this.normalCache ??= new Map();
    const hit = this.normalCache.get(key);
    if (hit) return hit;
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(image.width, image.height) : Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(0, 0, image.width, image.height);
    // on screen (y down) the part turns by φ; in the normals' frame (green up) that's −φ. A flip mirrors x, and the turn with it
    const phi = (step / steps) * Math.PI * 2 * (flipped ? -1 : 1);
    const [c, s] = [Math.cos(phi), Math.sin(phi)];
    for (let i = 0; i < data.data.length; i += 4) {
      if (!data.data[i + 3]) continue;
      let nx = data.data[i] / 127.5 - 1;
      const ny = data.data[i + 1] / 127.5 - 1;
      if (flipped) nx = -nx;
      data.data[i] = Math.round((nx * c + ny * s + 1) * 127.5);
      data.data[i + 1] = Math.round((-nx * s + ny * c + 1) * 127.5);
    }
    ctx.putImageData(data, 0, 0);
    this.normalCache.set(key, canvas);
    return canvas;
  }

  draw(context, position = { x: 0, y: 0 }, scale = 1, pick = part => this.image(part.image)) {
    const flipped = this.source !== this._direction;
    const values = this.motion?.current;
    context.save();
    context.translate(position.x, position.y);
    context.scale(flipped ? -scale : scale, scale);
    // a flip turns about the middle of the origin's pixel column, as Atelier's mirrored frames do
    if (flipped) context.translate(-1, 0);
    // a 3D motion carries each part's depth: draw the furthest first (a stable sort keeps the cut order for ties)
    let parts = this.rig.directions[this.source].parts;
    if (values && parts.some(p => values[`${p.bone}.depth`] !== undefined)) {
      parts = [...parts].sort((a, b) => (values[`${a.bone}.depth`] ?? 0) - (values[`${b.bone}.depth`] ?? 0));
    }
    for (const part of parts) {
      const at = this.bone(part, values);
      context.save();
      context.translate(at.x, at.y);
      context.rotate(at.rotation);
      // a bone stretches along itself when it swings towards or away from the camera
      context.scale(at.scale, 1);
      context.rotate(-part.angle);
      context.translate(-part.joint.x, -part.joint.y);
      const image = pick(part, at, flipped);
      if (image) context.drawImage(image, part.offset.x, part.offset.y);
      context.restore();
    }
    context.restore();
  }
}
