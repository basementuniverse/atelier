// Tiles and scenes in MCP (Phase 17): tiles pro, tiles from models, a scene's layout and its 3D blockout.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Project } from '../core/project.js';
import type { Providers } from '../providers/registry.js';
import type { OpResult } from '../core/pipeline.js';
import { generateTilesPro, tilesFromModel } from '../core/tiles.js';
import { blockoutState, sceneBlockout, scenePlacements, writeSceneLayout } from '../core/scene.js';
import { assetContactSheet } from '../core/ops.js';

type Content = CallToolResult['content'][number];
const text = (v: unknown): Content => ({ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) });
const image = (png: Buffer): Content => ({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });

async function run(fn: () => Promise<Content[]>): Promise<CallToolResult> {
  try {
    return { content: await fn() };
  } catch (e) {
    return { content: [text(e instanceof Error ? e.message : String(e))], isError: true };
  }
}

const opLines = (r: OpResult) => [
  r.done.length ? `Done: ${r.done.join(', ')}` : '',
  r.pending.length ? `Pending (job_wait to collect): ${r.pending.map(p => p.id).join(', ')}` : '',
  ...r.warnings,
].filter(Boolean);

export function registerTileTools(server: McpServer, project: Project, providers: Providers) {
  const sheet = async (assetId: string) => {
    try {
      return [image(await assetContactSheet(project, { assetId, stage: 'raw', maxWidth: 1400 }))];
    } catch {
      return [];
    }
  };

  server.registerTool(
    'generate_tiles_pro',
    {
      title: 'Generate tiles pro (PixelLab)',
      description:
        "Paid (PixelLab /create-tiles-pro, a background job of about 1–2 minutes). Tiles beyond generate_tileset's square Wang sets, into a 'tileset' asset (created from tileSize if missing): shape square, hex (flat top), hex_pointy, octagon or oblique; feature roads (18 square path tiles, named road-<n e s w joined>, with their edge masks), tileset (a terrain transition: 16 Wang tiles, or a 32-tile coastline for hexes, with their corner or edge masks; describe it as 'grass to water'), building (a construction kit: floor, walls, doorways, pillar, stairs; square or oblique); or no feature for numbered variations ('1) grass 2) dirt 3) stones'). Isometric is out of scope. tile-map draws square grids only: hex and octagon tiles export as a tileset to place in your own grid.",
      inputSchema: {
        assetId: z.string(),
        description: z.string().min(1).max(4000),
        shape: z.enum(['square', 'hex', 'hex_pointy', 'octagon', 'oblique']).optional().describe('default square'),
        feature: z.enum(['roads', 'tileset', 'building']).optional(),
        tileSize: z.number().int().min(16).max(128).optional().describe('px, for a new asset (32 suits most)'),
        tileHeight: z.number().int().min(16).max(256).optional(),
        name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional().describe('the tiles\' name stem (default from the description, or road / building)'),
        view: z.enum(['top-down', 'high top-down', 'low top-down', 'side']).optional(),
        outline: z.enum(['outline', 'segmentation']).optional(),
        styleImages: z.array(z.string()).optional().describe('tiles to match in shape and style: frame references or PNG paths (not with a feature)'),
        building: z.object({ wallTiles: z.number().int().min(1).max(3).optional(), wall: z.string().optional(), floor: z.string().optional(), upper: z.string().optional() }).optional(),
        elevation: z.number().int().min(0).max(12).optional().describe('feature tileset: a raised plateau'),
        boundaryAmplitude: z.number().min(0).max(0.3).optional(),
        seed: z.number().int().optional(),
        timeoutSec: z.number().int().nonnegative().optional(),
      },
    },
    args =>
      run(async () => {
        const r = await generateTilesPro(project, providers, args);
        return [text(opLines(r).join('\n') || 'Submitted.'), ...(r.done.length ? await sheet(args.assetId) : [])];
      })
  );

  server.registerTool(
    'tile_from_model',
    {
      title: 'Tiles rendered from a model',
      description:
        "Free. Render another asset's 3D model (a wall, cliff, fence or bridge module: generate_model, or boxes on the Model page) into a tileset's tiles at the tileset's camera (style.views by kind, or pitch), one tile per turn, with one scale that fits every turn in the tile (or scale). The model's ground point goes on the tile's bottom edge (anchor 'center' for flat ground). Each tile records the model and turn; normalise_frames and qa_report (seams) as for any tileset.",
      inputSchema: {
        assetId: z.string().describe('the tileset (created from tileSize if missing)'),
        from: z.string().describe('the asset whose model to render'),
        tiles: z.array(z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/), yaw: z.number() })).optional().describe("default one tile named after `from`, at yaw 0"),
        tileSize: z.number().int().positive().optional(),
        tileHeight: z.number().int().positive().optional(),
        pitch: z.number().min(0).max(90).optional(),
        anchor: z.enum(['bottom', 'center']).optional(),
        scale: z.number().positive().optional().describe('canvas px per model unit'),
      },
    },
    args =>
      run(async () => {
        const r = await tilesFromModel(project, args);
        return [text([`Rendered ${r.tiles.join(', ')} into ${args.assetId} at ${Math.round(r.scale * 100) / 100} px a unit.`, ...r.warnings].join('\n')), ...(await sheet(args.assetId))];
      })
  );

  server.registerTool(
    'scene_layout',
    {
      title: "A scene's layout",
      description:
        "Free. Where each prop cut from a scene mockup (extract_objects into assets) stands in it: its pivot's position in game px (the mockup's px × the cut's scale ÷ the working scale) and its draw order (back to front by the bottom of its box). Writes exports/<scene>/<scene>-layout.json; export_asset on the scene and export_project add it to the content list as <scene>-layout, beside the props' sprites. tile-map has no object layers, so a game places the sprites itself (in tile-map's postRender, say).",
      inputSchema: { assetId: z.string() },
    },
    args =>
      run(async () => {
        const placed = scenePlacements(project, args.assetId);
        if (!placed.length) throw new Error(`Nothing was cut from ${args.assetId} with its position: extract_objects { assetId: "${args.assetId}" } first`);
        const { file, layout } = writeSceneLayout(project, args.assetId);
        return [text([`${project.rel(file)}: ${layout.width}×${layout.height}, ${layout.objects.length} object(s)`, ...layout.objects.map(o => `${o.id} at (${o.x}, ${o.y}), z ${o.z}`)].join('\n'))];
      })
  );

  server.registerTool(
    'scene_blockout',
    {
      title: 'A scene in 3D',
      description:
        "Paid (fal SAM 3D Objects, about $0.02). The props cut from a scene mockup, built in 3D at once from the mockup with one mask each, laid out as it shows them: the scene's model becomes the whole blockout (render_model shows it at the game's camera), and each prop gets its own object as its model, with its pose (model_fit_view, then generate_rotation { method: 'model' } renders it in every direction). props picks some. Untested live.",
      inputSchema: {
        assetId: z.string(),
        props: z.array(z.string()).optional(),
        seed: z.number().int().optional(),
        timeoutSec: z.number().int().nonnegative().optional(),
      },
    },
    args =>
      run(async () => {
        const r = await sceneBlockout(project, providers, args);
        const state = blockoutState(project, args.assetId);
        return [text([...opLines(r), state.scene ? `The scene's model: ${state.scene}; props with their own: ${state.props.join(', ') || 'none yet'}.` : ''].filter(Boolean).join('\n'))];
      })
  );
}
