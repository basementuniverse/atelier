/**
 * Draws a villager from a character kit exported by Atelier (export_asset on a
 * kit, Phase 13): a body's Sprite from @basementuniverse/sprite, with the kit's
 * parts on its head (and held items on their joints), each frame where the
 * body's `head` and `head-axis` attachment points put it.
 *
 *   import { Sprite } from '@basementuniverse/sprite';
 *   import { KitSprite } from './art/exports/kit-runtime.js';
 *
 *   const kit = ContentManager.get('villager-kit');
 *   const sprite = new Sprite(ContentManager.get('body-visitor-sprite'));
 *   const villager = new KitSprite(kit, name => ContentManager.get(name), {
 *     sprite,
 *     body: 'body-visitor',
 *     parts: ['hair-messy', 'hat-cap'],          // or KitSprite.roll(kit).parts
 *     tints: { tint: '#c0582a', skin: '#e8b48a' },
 *   });
 *   sprite.direction = 'w';
 *   sprite.animation = 'walk';
 *   // each frame
 *   villager.update(dt);
 *   villager.draw(context);
 *
 * Tint layers are grey masks of a part's (or body's) keyed pixels: each named
 * colour multiplies its mask and is drawn over the image.
 */
export class KitSprite {
  /**
   * @param kit the `<kit>-kit` content item
   * @param image looks up an image by name, e.g. `name => ContentManager.get(name)`
   * @param options the body's Sprite, its name in the kit, the parts and tint colours
   */
  constructor(kit, image, options) {
    if (kit.type !== 'atelier-kit') throw new Error('Not an Atelier kit item');
    this.kit = kit;
    this.image = image;
    this.sprite = options.sprite;
    this.body = options.body;
    this.tints = options.tints ?? {};
    this.parts = KitSprite.withUnderHat(kit, options.parts ?? []);
    this.cache = new Map();
  }

  /** A random villager: a body, and in each slot a part (or none) by its chance, never two a rule excludes */
  static roll(kit, random = Math.random) {
    const bodies = Object.keys(kit.bodies);
    const body = bodies[Math.floor(random() * bodies.length)];
    const parts = [];
    const replacements = new Set(Object.values(kit.rules.underHat ?? {}));
    for (const [slot, s] of Object.entries(kit.slots)) {
      if (random() > s.chance) continue;
      const options = Object.keys(kit.parts).filter(p => kit.parts[p].slot === slot && !replacements.has(p));
      const allowed = options.filter(p => !(kit.rules.excludes ?? []).some(group => group.includes(p) && group.some(q => q !== p && parts.includes(q))));
      if (allowed.length) parts.push(allowed[Math.floor(random() * allowed.length)]);
    }
    return { body, parts: KitSprite.withUnderHat(kit, parts) };
  }

  /** Parts swapped for their underHat versions when a part that clips their slot is there */
  static withUnderHat(kit, parts) {
    const clipping = new Set(parts.flatMap(p => kit.slots[kit.parts[p]?.slot]?.clips ?? []));
    return parts.map(p => (clipping.has(kit.parts[p]?.slot) && kit.rules.underHat?.[p] ? kit.rules.underHat[p] : p));
  }

  update(dt) {
    this.sprite.update(dt);
  }

  /** The parts drawn facing a direction, in z order */
  partsFacing(direction) {
    return this.parts
      .filter(p => this.kit.parts[p]?.images[direction])
      .sort((a, b) => this.kit.parts[a].z[direction] - this.kit.parts[b].z[direction]);
  }

  draw(context) {
    const s = this.sprite;
    const direction = s.direction;
    const parts = this.partsFacing(direction);
    for (const p of parts.filter(p => this.kit.parts[p].z[direction] < 0)) this.drawPart(context, p, direction, parts);
    s.draw(context);
    for (const key of this.kit.bodies[this.body]?.tints ?? []) {
      const mask = s.getImage(direction, `tint-${key}`);
      if (mask && this.tints[key]) this.withSprite(context, () => context.drawImage(this.tinted(mask, this.tints[key]), -s.origin.x, -s.origin.y));
    }
    for (const p of parts.filter(p => this.kit.parts[p].z[direction] >= 0)) this.drawPart(context, p, direction, parts);
  }

  withSprite(context, draw) {
    const s = this.sprite;
    context.save();
    context.translate(s.position.x, s.position.y);
    context.scale(s.scale, s.scale);
    context.rotate(s.rotation);
    draw();
    context.restore();
  }

  drawPart(context, name, direction, all) {
    const kit = this.kit;
    const part = kit.parts[name];
    const slot = kit.slots[part.slot];
    const point = this.sprite.getAttachmentPoint(slot.joint ?? kit.head.point);
    if (!point) return;
    let scale = 1 / kit.head.scale;
    let rotation = 0;
    const axis = slot.joint ? null : this.sprite.getAttachmentPoint(kit.head.axisPoint);
    if (axis) {
      const dx = axis.x - point.x, dy = axis.y - point.y;
      scale = Math.hypot(dx, dy) / kit.head.axis / kit.head.scale;
      rotation = Math.atan2(dx, -dy);
    }
    let img = this.image(part.images[direction]);
    if (!img) return;
    // a hat's clips: what it covers is removed above its lowest row
    const clippers = all.filter(q => (kit.slots[kit.parts[q].slot].clips ?? []).includes(part.slot));
    if (clippers.length) img = this.clipped(name, direction, img, clippers);
    const off = part.offset?.[direction] ?? { x: 0, y: 0 };
    const neck = { x: kit.origin.x + kit.head.neck.x - off.x, y: kit.origin.y + kit.head.neck.y - off.y };
    this.withSprite(context, () => {
      context.translate(point.x, point.y);
      context.rotate(rotation);
      context.scale(scale, scale);
      context.drawImage(img, -neck.x, -neck.y);
      for (const [key, layers] of Object.entries(part.tints ?? {})) {
        const mask = this.tints[key] && this.image(layers[direction]);
        if (mask) context.drawImage(this.tinted(mask, this.tints[key]), -neck.x, -neck.y);
      }
    });
  }

  /** A grey mask times a colour, keeping the mask's alpha */
  tinted(mask, colour) {
    const key = `tint:${colour}`;
    let byColour = this.cache.get(mask);
    if (!byColour) this.cache.set(mask, (byColour = new Map()));
    if (byColour.has(key)) return byColour.get(key);
    const c = document.createElement('canvas');
    c.width = mask.width;
    c.height = mask.height;
    const g = c.getContext('2d');
    g.drawImage(mask, 0, 0);
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = colour;
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(mask, 0, 0);
    byColour.set(key, c);
    return c;
  }

  clipped(name, direction, img, clippers) {
    const key = `${name}/${direction}/${clippers.join('+')}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    for (const q of clippers) {
      const hat = this.image(this.kit.parts[q].images[direction]);
      if (!hat) continue;
      const h = document.createElement('canvas');
      h.width = hat.width;
      h.height = hat.height;
      const hg = h.getContext('2d');
      hg.drawImage(hat, 0, 0);
      const data = hg.getImageData(0, 0, h.width, h.height).data;
      for (let x = 0; x < Math.min(c.width, h.width); x++) {
        let brim = -1;
        for (let y = h.height - 1; y >= 0; y--) if (data[(y * h.width + x) * 4 + 3] > 127) { brim = y; break; }
        if (brim > 0) g.clearRect(x, 0, 1, brim);
      }
    }
    this.cache.set(key, c);
    return c;
  }
}
