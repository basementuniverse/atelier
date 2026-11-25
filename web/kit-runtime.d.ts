/** The `<kit>-kit` content item that export_asset writes for a character kit */
export type KitItem = {
  type: 'atelier-kit';
  version: number;
  /** the parts' frames: their size, and their origin (the neck, rounded) */
  size: { x: number; y: number };
  origin: { x: number; y: number };
  head: { scale: number; axis: number; point: string; axisPoint: string; neck: { x: number; y: number } };
  bodies: Record<string, { sprite: string; locked: boolean; tints: string[] }>;
  slots: Record<string, { z: Record<string, number>; clips: string[]; joint: string | null; chance: number }>;
  parts: Record<string, { slot: string; directions: string[]; z: Record<string, number>; offset?: Record<string, { x: number; y: number }>; images: Record<string, string>; tints?: Record<string, Record<string, string>> }>;
  rules: { excludes: string[][]; underHat: Record<string, string> };
  tints: string[];
};

/** The parts of @basementuniverse/sprite's Sprite that KitSprite uses */
export type SpriteLike = {
  direction: string;
  position: { x: number; y: number };
  scale: number;
  rotation: number;
  origin: { x: number; y: number };
  update(dt: number): unknown;
  draw(context: CanvasRenderingContext2D): void;
  getAttachmentPoint(name: string): { x: number; y: number } | null;
  getImage(direction?: string, layer?: string): CanvasImageSource | null;
};

export class KitSprite {
  /**
   * @param kit the `<kit>-kit` content item
   * @param image looks up an image by name, e.g. `name => ContentManager.get(name)`
   */
  constructor(kit: KitItem, image: (name: string) => any, options: { sprite: SpriteLike; body: string; parts?: string[]; tints?: Record<string, string> });
  readonly sprite: SpriteLike;
  body: string;
  parts: string[];
  tints: Record<string, string>;
  /** A random villager: a body, and in each slot a part (or none) by its chance, never two a rule excludes */
  static roll(kit: KitItem, random?: () => number): { body: string; parts: string[] };
  /** Parts swapped for their underHat versions when a part that clips their slot is there */
  static withUnderHat(kit: KitItem, parts: string[]): string[];
  update(dt: number): void;
  /** The parts drawn facing a direction, in z order */
  partsFacing(direction: string): string[];
  draw(context: CanvasRenderingContext2D): void;
}
