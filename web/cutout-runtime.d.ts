/** The `<id>-cutout` content item: parts on bones, and motions as MultiAnimation options per direction */
export type CutoutRig = {
  type: 'atelier-cutout';
  version: number;
  size: { x: number; y: number };
  origin: { x: number; y: number };
  directions: Record<string, unknown>;
  animations: Record<string, { duration: number; mode: string; contacts?: number[]; frames: number; directions: Record<string, unknown> }>;
};

export class CutoutSprite {
  /**
   * @param rig the `<id>-cutout` content item
   * @param image looks up a part's image by name, e.g. `name => ContentManager.get(name)`
   * @param MultiAnimation the class from @basementuniverse/animation
   */
  constructor(rig: CutoutRig, image: (name: string) => any, MultiAnimation: new (options: any) => any);
  /** Turning keeps the motion's place, so a walk carries on through a turn */
  direction: string;
  finished: boolean;
  readonly animations: string[];
  /** How far through the animation it is, 0 to 1 */
  readonly progress: number;
  /** Play an animation from its start; with no name, go back to the rest pose */
  play(name?: string): void;
  update(dt: number): void;
  draw(context: CanvasRenderingContext2D, position?: { x: number; y: number }, scale?: number): void;
  /**
   * A named point (export_cutout { points }) now, relative to the sprite's origin in sprite pixels, with the
   * rotation of its bone in radians; a flipped direction's flip applied. Undefined if there's no such point.
   */
  getAttachmentPoint(name: string): { x: number; y: number; rotation: number } | undefined;
  /**
   * The parts' normal maps (export_cutout with normals), where draw() puts the parts, each part's vectors
   * turned with it (and mirrored for a flipped direction). Draw into a normal buffer cleared to (128, 128, 255).
   */
  drawNormals(context: CanvasRenderingContext2D, position?: { x: number; y: number }, scale?: number, normals?: (name: string) => any): void;
}
