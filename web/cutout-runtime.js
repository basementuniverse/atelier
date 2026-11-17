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

  /** Where a part's bone is now, relative to the sprite's origin */
  bone(part, values) {
    if (!values) return { x: part.joint.x, y: part.joint.y, rotation: part.angle, scale: 1 };
    return { x: values[`${part.bone}.x`], y: values[`${part.bone}.y`], rotation: values[`${part.bone}.rotation`], scale: values[`${part.bone}.scale`] };
  }

  draw(context, position = { x: 0, y: 0 }, scale = 1) {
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
      context.drawImage(this.image(part.image), part.offset.x, part.offset.y);
      context.restore();
    }
    context.restore();
  }
}
