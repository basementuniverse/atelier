// Recipes (Phase 12): the proven pipelines as data. Each is a button in the web app and an MCP
// prompt in Claude. A recipe that needs judgement (choosing a generator, reading a seam, judging a
// head) becomes a task for the next queue run; one that doesn't runs on the server, step by step,
// through the same functions the tools call, so budgets, provenance and the ledger work unchanged.
import { z } from 'zod';
import type { Project } from '../project.js';
import type { Providers } from '../../providers/registry.js';
import type { ProviderName } from '../env.js';
import type { AssetKindName } from '../schema.js';
import type { Estimate } from '../estimate.js';

export type RecipeContext = {
  project: Project;
  providers: Providers;
  /** this run's id */
  runId: string;
  /** kept between steps (and across a wait): the candidate set, the request, what came back */
  state: Record<string, unknown>;
};

/** What a step did: a note for the run's log, and whether the run waits or stops here */
export type StepOutcome = {
  note?: string;
  /** wait for a human request; `after` runs once it's answered */
  waitRequest?: string;
  /** wait for provider jobs (gen ids) that were still running when the step's own wait ran out */
  waitJobs?: string[];
  /** stop the run here, with the reason (a pick of none, QA errors, changes asked for) */
  stop?: string;
};

export type RecipeStep = {
  id: string;
  title: string;
  /** spends provider money */
  paid?: boolean;
  run(ctx: RecipeContext): Promise<StepOutcome | void>;
  /** after a waited-on request is answered: stop, or carry on (with a note) */
  after?(ctx: RecipeContext, request: { status: string; result?: Record<string, unknown> }): Promise<StepOutcome | void> | StepOutcome | void;
};

export type Recipe<A extends z.ZodObject = z.ZodObject> = {
  id: string;
  title: string;
  /** one line for the button's tooltip and the prompt's description */
  description: string;
  /** the kinds of asset it's for; null for the whole project */
  kinds: AssetKindName[] | null;
  inputs: A;
  /** needs Claude's eyes and choices: it becomes a task (kind 'recipe') instead of running on the server */
  judgement: (project: Project, args: z.infer<A>) => boolean;
  estimate: (project: Project, args: z.infer<A>, has: (p: ProviderName) => boolean) => Estimate;
  /** the protocol in words, for Claude: the MCP prompt's text and the recipe task's brief */
  instructions: (project: Project, args: z.infer<A>) => string;
  /** the steps the server runs (when no judgement is needed) */
  steps: (project: Project, args: z.infer<A>) => RecipeStep[];
};

/** Define a recipe with its input type carried through */
export const defineRecipe = <A extends z.ZodObject>(r: Recipe<A>): Recipe<A> => r;

export const FREE: Estimate = { usd: 0, basis: 'free', note: 'free: runs locally' };

/** an asset id input */
export const assetArg = z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).describe('the asset');
