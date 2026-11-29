import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';

/**
 * What each tool does to the project and the world, as MCP tool annotations,
 * so clients can ask before the calls that matter. Every tool is listed: the
 * server refuses to register one that isn't, and test/annotations.test.ts runs
 * the read-only ones to check that they write nothing.
 *
 * - reads: changes nothing.
 * - adds: makes new things, or rebuilds derived ones (normalised frames,
 *   exports, QA) that can be made again for free.
 * - replaces: may overwrite or remove raw frames, records (an effect, a shape
 *   or a fit the user may have set by hand), settings or a named file. A
 *   generation's images come back with asset_revert; imported and locally
 *   edited frames may not, so these count as destructive.
 *
 * `paid` spends the user's credit at a provider; `sometimes` does for some
 * arguments. Either way the call goes to a provider, so it's open-world.
 */
type Effect = 'reads' | 'adds' | 'replaces';
type Cost = 'free' | 'sometimes' | 'paid';
export type ToolTraits = {
  effect: Effect;
  cost: Cost;
  /** free, but it still talks to a provider */
  network?: boolean;
  /** running it again with the same arguments changes nothing more */
  again?: boolean;
};

const TRAITS: Record<string, ToolTraits> = {};
const list = (traits: ToolTraits, names: string) => {
  for (const name of names.trim().split(/\s+/)) {
    if (TRAITS[name]) throw new Error(`${name} is listed twice`);
    TRAITS[name] = traits;
  }
};

list({ effect: 'reads', cost: 'free' }, `
  next_steps project_status style_guide_get asset_list asset_get asset_history reference_list template_list
  motion_list motion_get motion_catalogue job_status usage_report contact_sheet render_model task_get
  ui_frames ui_candidates ui_state ui_request ui_pose_preview ui_objects ui_export_preview`);
list({ effect: 'reads', cost: 'free', network: true }, 'usage_balance motion_presets');

// local: new things, or derived ones made again
list({ effect: 'adds', cost: 'free', again: true }, `
  project_init normalise_frames preview_gif qa_walk_cycle qa_report export_asset export_project scene_layout skeleton_render_guides skeleton_create kit_sweep web_app`);
list({ effect: 'adds', cost: 'free' }, `
  asset_create reference_create task_create task_claim task_update task_complete
  task_list human_pick human_review human_mask human_pose human_annotate human_model annotate_frames`);

// local: overwrites or removes
list({ effect: 'replaces', cost: 'free', again: true }, `
  project_config_update style_guide_update style_guide_derive asset_update asset_set_mirror asset_revert candidate_select
  import_frames import_tileset clean_strays quantise_palette palette_extract palette_swap pixelate animate_retime
  template_save skeleton_animate motion_delete model_texture_edit model_share model_clip_pick tile_from_model
  kit_create kit_update pose_still motion_blend qa_review direction_audit
  outline drop_shadow hit_flash silhouette collision_shape attachment_keyframes export_cutout model_hold model_fit_view
  model_score motion_export`);
list({ effect: 'replaces', cost: 'free' }, 'direction_note motion_edit ui_request_submit ui_tasks_select');

// waiting for, collecting and cancelling provider jobs (already paid for)
list({ effect: 'replaces', cost: 'free', network: true, again: true }, 'job_wait asset_collect job_cancel');

// providers
list({ effect: 'adds', cost: 'paid' }, `
  generate_variations decompose_layers reference_generate upscale_image`);
list({ effect: 'adds', cost: 'sometimes' }, 'reference_extract');
list({ effect: 'replaces', cost: 'paid' }, `
  generate_character generate_image edit_image remove_background generate_tileset generate_tiles_pro
  animate_from_prompt animate_transfer_motion animate_from_keyframes animate_from_skeleton generate_pose
  generate_model rig_model model_clip scene_blockout motion_from_video kit_part_add`);
list({ effect: 'replaces', cost: 'sometimes' }, `
  generate_rotation animate_from_model animate_edit normal_map body_estimate skeleton_estimate extract_objects motion_import`);

export const TOOL_TRAITS: Readonly<Record<string, ToolTraits>> = TRAITS;

export function annotationsOf(name: string): ToolAnnotations {
  const t = traitsOf(name);
  return {
    readOnlyHint: t.effect === 'reads',
    destructiveHint: t.effect === 'replaces',
    idempotentHint: t.effect === 'reads' || !!t.again,
    openWorldHint: t.cost !== 'free' || !!t.network,
  };
}

function traitsOf(name: string): ToolTraits {
  const t = Object.hasOwn(TRAITS, name) ? TRAITS[name] : undefined;
  if (!t) throw new Error(`The tool ${name} isn't in src/mcp/annotations.ts: say what it does there`);
  return t;
}

type ToolConfig = { title?: string; description?: string; annotations?: ToolAnnotations; _meta?: Record<string, unknown> };

/** A tool's registration with its annotations, what it costs (`_meta`, which MCP has no hint for) and that cost first in its description */
export function annotated<T extends ToolConfig>(name: string, config: T): T {
  const { cost } = traitsOf(name);
  const said = /^(Paid|Free|Sometimes paid)\b/.test(config.description ?? '');
  const lead = said || cost === 'free' ? '' : cost === 'paid' ? 'Paid. ' : 'Sometimes paid. ';
  return {
    ...config,
    description: `${lead}${config.description ?? ''}`,
    annotations: { ...annotationsOf(name), ...config.annotations },
    _meta: { ...config._meta, 'atelier/cost': cost },
  };
}
