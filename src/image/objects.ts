import { blank, type BBox, type Rgba } from './raw.js';
import { components } from './strays.js';

/**
 * Objects in an image with transparency (a decomposed layer, a matted
 * mockup): 8-connected components, with pieces that sit close together
 * merged into one object (a lamp and its detached flame, a fence and its
 * posts), specks dropped, and anything covering most of the image marked as
 * background.
 */

export type FoundObject = {
  bbox: BBox;
  /** visible pixels */
  area: number;
  /** share of them that are solid (alpha ≥ 200): under 0.15 on every glow, shadow and ghost seen live, over 0.75 on every object */
  solid: number;
  /** the bounding box covers more than maxShare of the image */
  background: boolean;
  /** pixel indices (y * width + x) */
  pixels: number[];
};

export type FindObjectsOptions = {
  /** alpha above which a pixel belongs to an object (default 16: decomposed layers have soft edges) */
  threshold?: number;
  /** pieces at most this many empty px apart are one object (default 1.5% of the longer side, at least 2) */
  mergeDistance?: number;
  /** objects with fewer visible pixels are dropped (default 0.02% of the image, at least 16) */
  minArea?: number;
  /** objects whose box covers more than this share of the image are backgrounds (default 0.6) */
  maxShare?: number;
};

/** A pixel of component k with a neighbour outside it: only these can be closest to another component */
function onEdge(label: Int32Array, width: number, height: number, x: number, y: number, k: number): boolean {
  if (x === 0 || y === 0 || x === width - 1 || y === height - 1) return true;
  return label[y * width + x - 1] !== k || label[y * width + x + 1] !== k || label[(y - 1) * width + x] !== k || label[(y + 1) * width + x] !== k;
}

/** Empty px between two boxes (0 when they touch or overlap) */
function gap(a: BBox, b: BBox): number {
  const dx = Math.max(0, Math.max(a.left, b.left) - Math.min(a.right, b.right) - 1);
  const dy = Math.max(0, Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom) - 1);
  return Math.max(dx, dy);
}

/** Objects in reading order (top to bottom, then left to right) */
export function findObjects(img: Rgba, opts: FindObjectsOptions = {}): FoundObject[] {
  const threshold = opts.threshold ?? 16;
  const mergeDistance = opts.mergeDistance ?? Math.max(2, Math.round(Math.max(img.width, img.height) * 0.015));
  const minArea = opts.minArea ?? Math.max(16, Math.round(img.width * img.height * 0.0002));
  const maxShare = opts.maxShare ?? 0.6;

  // faint single-pixel specks never make an object on their own and would only slow the merge
  const parts = components(img, threshold).filter(c => c.area > 2 || c.maxAlpha > 64);
  const parent = parts.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  if (mergeDistance > 0) {
    const { width, height } = img;
    const label = new Int32Array(width * height).fill(-1);
    parts.forEach((c, k) => c.pixels.forEach(p => (label[p] = k)));
    // pixels at most mergeDistance empty px apart (Chebyshev), i.e. within r of each other
    const r = mergeDistance + 1;
    // Objects (pieces of at least minArea) merge with each other; a smaller piece only joins
    // the first object near it, so a trail of specks can't chain separate objects together.
    const big = (k: number) => parts[k].area >= minArea;
    for (let i = 0; i < parts.length; i++) {
      if (!big(i)) continue;
      // boxes too far apart can't hold close pixels; this keeps the pixel scan rare
      const near = new Set<number>();
      for (let j = 0; j < parts.length; j++) {
        if (j === i || find(j) === find(i) || (!big(j) && parent[j] !== j)) continue;
        if (gap(parts[i].bbox, parts[j].bbox) <= mergeDistance) near.add(j);
      }
      if (!near.size) continue;
      for (const p of parts[i].pixels) {
        if (!near.size) break;
        const x = p % width;
        const y = (p - x) / width;
        if (!onEdge(label, width, height, x, y, i)) continue;
        for (let yy = Math.max(0, y - r); yy <= Math.min(height - 1, y + r); yy++) {
          for (let xx = Math.max(0, x - r); xx <= Math.min(width - 1, x + r); xx++) {
            const j = label[yy * width + xx];
            if (j < 0 || !near.has(j)) continue;
            if (big(j)) parent[find(j)] = find(i);
            else parent[j] = find(i);
            for (const k of near) if (find(k) === find(i)) near.delete(k);
          }
        }
      }
    }
  }

  const groups = new Map<number, FoundObject>();
  parts.forEach((c, i) => {
    const root = find(i);
    const g = groups.get(root);
    if (!g) {
      groups.set(root, { bbox: { ...c.bbox }, area: c.area, solid: 0, background: false, pixels: [...c.pixels] });
      return;
    }
    g.area += c.area;
    for (const p of c.pixels) g.pixels.push(p);
    g.bbox.left = Math.min(g.bbox.left, c.bbox.left);
    g.bbox.top = Math.min(g.bbox.top, c.bbox.top);
    g.bbox.right = Math.max(g.bbox.right, c.bbox.right);
    g.bbox.bottom = Math.max(g.bbox.bottom, c.bbox.bottom);
  });

  const total = img.width * img.height;
  return [...groups.values()]
    .filter(o => o.area >= minArea)
    .map(o => ({
      ...o,
      solid: o.pixels.filter(p => img.data[p * 4 + 3] >= 200).length / o.area,
      background: ((o.bbox.right - o.bbox.left + 1) * (o.bbox.bottom - o.bbox.top + 1)) / total > maxShare,
    }))
    .sort((a, b) => a.bbox.top - b.bbox.top || a.bbox.left - b.bbox.left);
}

/** The object alone, cropped to its box (other objects' pixels inside the box are left out) */
export function cropObject(img: Rgba, obj: FoundObject): Rgba {
  const w = obj.bbox.right - obj.bbox.left + 1;
  const h = obj.bbox.bottom - obj.bbox.top + 1;
  const out = blank(w, h);
  for (const p of obj.pixels) {
    const x = p % img.width;
    const y = (p - x) / img.width;
    img.data.copy(out.data, ((y - obj.bbox.top) * w + (x - obj.bbox.left)) * 4, p * 4, p * 4 + 4);
  }
  // keep the soft edge pixels around the object (alpha ≤ threshold) that components() left out
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const di = (y * w + x) * 4;
      if (out.data[di + 3]) continue;
      const si = ((y + obj.bbox.top) * img.width + (x + obj.bbox.left)) * 4;
      const a = img.data[si + 3];
      if (!a) continue;
      // only faint pixels touching the object, so a neighbour's solid pixels stay out
      if (a <= 16 && touches(out, x, y)) img.data.copy(out.data, di, si, si + 4);
    }
  }
  return out;
}

function touches(img: Rgba, x: number, y: number): boolean {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if ((dx || dy) && nx >= 0 && ny >= 0 && nx < img.width && ny < img.height && img.data[(ny * img.width + nx) * 4 + 3] > 16) return true;
    }
  }
  return false;
}
