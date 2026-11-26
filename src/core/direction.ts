import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import { newId } from './project.js';
import { DirectionNote, TaskTemplate, type AssetRecord, type Task } from './schema.js';
import type { TaskInput } from './tasks.js';

/**
 * Direction memory (SPEC §12 Phase 16): standing notes, kept on the style
 * guide (for every asset, or some kinds) and on an asset, that buildPrompt
 * adds to every prompt and Claude sees with each task; and task templates,
 * instructions you reuse, in art/templates/.
 */

// -----------------------------------------------------------------------------
// Notes
// -----------------------------------------------------------------------------

/** Where a note lives: an asset's, or the style guide's */
export type NoteHome = { assetId?: string };

/** The notes that apply to an asset: the style guide's for every asset or its kind, then its own. With no asset, the style guide's for every asset. */
export function notesFor(project: Project, asset?: Partial<Pick<AssetRecord, 'kind' | 'directionNotes'>>): DirectionNote[] {
  const style = project.styleGuide().directionNotes.filter(n => !n.kinds?.length || (asset?.kind !== undefined && n.kinds.includes(asset.kind)));
  return [...style, ...(asset?.directionNotes ?? [])];
}

/** The notes as they go into a provider's prompt (those not kept out of prompts) */
export function promptNotes(project: Project, asset?: Partial<Pick<AssetRecord, 'kind' | 'directionNotes'>>): string {
  return notesFor(project, asset)
    .filter(n => n.prompt)
    .map(n => n.text.trim().replace(/[.\s]+$/, ''))
    .filter(Boolean)
    .join('; ');
}

function homeNotes(project: Project, home: NoteHome): DirectionNote[] {
  return home.assetId ? project.asset(home.assetId).directionNotes : project.styleGuide().directionNotes;
}

function saveNotes(project: Project, home: NoteHome, notes: DirectionNote[], what: string): void {
  if (home.assetId) project.replaceAsset(home.assetId, a => void (a.directionNotes = notes), 'direction_note');
  else {
    project.updateStyleGuide({ directionNotes: notes });
    project.record({ op: 'direction_note', note: `style guide: ${what}`, affectsExport: false });
  }
}

export type NoteInput = { text: string; prompt?: boolean; kinds?: DirectionNote['kinds']; task?: string; by?: DirectionNote['by'] };

/** Pin a note to an asset or the style guide */
export function addDirectionNote(project: Project, home: NoteHome, input: NoteInput): DirectionNote {
  if (home.assetId && input.kinds?.length) throw new Error("kinds are for the style guide's notes: an asset's notes are its own");
  const note = DirectionNote.parse({ id: newId('note'), text: input.text.trim(), prompt: input.prompt ?? true, kinds: input.kinds?.length ? input.kinds : undefined, task: input.task, by: input.by ?? 'you', at: new Date().toISOString() });
  saveNotes(project, home, [...homeNotes(project, home), note], `added "${note.text}"`);
  return note;
}

/** Change a note's words, or whether it goes into prompts */
export function editDirectionNote(project: Project, home: NoteHome, id: string, patch: { text?: string; prompt?: boolean; kinds?: DirectionNote['kinds'] | null }): DirectionNote {
  const notes = homeNotes(project, home);
  const i = notes.findIndex(n => n.id === id);
  if (i < 0) throw new Error(`No note ${id} on ${home.assetId ?? 'the style guide'}`);
  const next = DirectionNote.parse({
    ...notes[i],
    ...(patch.text !== undefined ? { text: patch.text.trim() } : {}),
    ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
    ...(patch.kinds !== undefined ? { kinds: patch.kinds?.length ? patch.kinds : undefined } : {}),
  });
  saveNotes(project, home, notes.map((n, j) => (j === i ? next : n)), `changed "${next.text}"`);
  return next;
}

export function removeDirectionNote(project: Project, home: NoteHome, id: string): void {
  const notes = homeNotes(project, home);
  const gone = notes.find(n => n.id === id);
  if (!gone) throw new Error(`No note ${id} on ${home.assetId ?? 'the style guide'}`);
  saveNotes(project, home, notes.filter(n => n.id !== id), `removed "${gone.text}"`);
}

/**
 * A note from an accepted task (Phase 16 step 2): its words to start from, the
 * user's instructions first (they said what was wrong), Claude's summary as
 * the alternative.
 */
export function lessonDraft(task: Pick<Task, 'instructions' | 'result' | 'title'>): { fromInstructions: string; fromSummary: string } {
  const first = (s: string) => s.trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ').slice(0, 300);
  return { fromInstructions: first(task.instructions || task.title), fromSummary: first(task.result?.summary ?? '') };
}

// -----------------------------------------------------------------------------
// Task templates
// -----------------------------------------------------------------------------

const templateFile = (project: Project, id: string) => {
  if (!/^[a-z0-9][a-z0-9-_]*$/.test(id)) throw new Error(`Not a template id: ${id}`);
  return path.join(project.templatesDir, `${id}.json`);
};

export function listTemplates(project: Project): TaskTemplate[] {
  if (!fs.existsSync(project.templatesDir)) return [];
  return fs
    .readdirSync(project.templatesDir)
    .filter(f => f.endsWith('.json'))
    .flatMap(f => {
      try {
        return [TaskTemplate.parse(JSON.parse(fs.readFileSync(path.join(project.templatesDir, f), 'utf8')))];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

export function readTemplate(project: Project, id: string): TaskTemplate {
  const file = templateFile(project, id);
  if (!fs.existsSync(file)) throw new Error(`No template "${id}" (template_list shows them)`);
  return TaskTemplate.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

export type TemplateInput = Omit<TaskTemplate, 'version' | 'createdAt' | 'updatedAt' | 'animations' | 'instructions'> & Partial<Pick<TaskTemplate, 'animations' | 'instructions'>>;

/** Save a template (a new one, or one replaced whole) */
export function saveTemplate(project: Project, input: TemplateInput): TaskTemplate {
  const file = templateFile(project, input.id);
  const t = new Date().toISOString();
  const was = fs.existsSync(file) ? readTemplate(project, input.id) : undefined;
  const template = TaskTemplate.parse({ ...input, version: 1, createdAt: was?.createdAt ?? t, updatedAt: t });
  fs.mkdirSync(project.templatesDir, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(template, null, 2) + '\n');
  fs.renameSync(tmp, file);
  project.record({ op: 'template_save', note: `${template.id}: ${template.title}${was ? ' (replaced)' : ''}`, affectsExport: false });
  return template;
}

export function deleteTemplate(project: Project, id: string): void {
  const file = templateFile(project, id);
  if (!fs.existsSync(file)) throw new Error(`No template "${id}"`);
  fs.rmSync(file);
  project.record({ op: 'template_delete', note: id, affectsExport: false });
}

/** A recipe's inputs from a template: its saved arguments, under any given now */
export function recipeArgs(project: Project, recipe: string, templateId: string | undefined, args: Record<string, unknown>): Record<string, unknown> {
  if (!templateId) return args;
  const t = readTemplate(project, templateId);
  if (!t.recipe) throw new Error(`Template "${t.id}" has no recipe inputs`);
  if (t.recipe.id !== recipe) throw new Error(`Template "${t.id}" is for the ${t.recipe.id} recipe, not ${recipe}`);
  return { ...t.recipe.args, ...Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== '')) };
}

/**
 * A task's input with a template under it: the template's kind, title,
 * scope, policy and brief where the input leaves them out, and its
 * instructions before the input's own words.
 */
export function withTemplate(project: Project, templateId: string, input: Partial<TaskInput>): TaskInput {
  const t = readTemplate(project, templateId);
  const kind = input.kind ?? t.kind ?? (t.animations.length ? 'brief' : t.recipe ? 'recipe' : 'edit');
  const scope = input.assetId && (t.scope || input.scope)
    ? {
        stage: input.scope?.stage ?? t.scope?.stage ?? 'frames',
        animation: input.scope?.animation ?? t.scope?.animation,
        directions: input.scope?.directions ?? t.scope?.directions,
        ...(input.scope?.frames ? { frames: input.scope.frames } : {}),
      }
    : undefined;
  return {
    ...input,
    kind,
    title: input.title?.trim() || `${t.title}${input.assetId ? `: ${input.assetId}` : ''}`,
    instructions: [t.instructions, input.instructions].map(s => s?.trim()).filter(Boolean).join('\n\n'),
    ...(scope ? { scope } : {}),
    policy: { ...t.policy, ...Object.fromEntries(Object.entries(input.policy ?? {}).filter(([, v]) => v !== undefined)) },
    ...(input.brief ? {} : t.animations.length || t.recipe ? { brief: { animations: t.animations, ...(t.recipe ? { recipe: t.recipe } : {}) } } : {}),
  };
}
