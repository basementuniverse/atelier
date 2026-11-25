// The recipes, in the order the web app and the prompt list show them.
import { newProp } from './new-prop.js';
import { newCharacter } from './new-character.js';
import { addAnimation } from './add-animation.js';
import { fixLoop } from './fix-loop.js';
import { vehicleDirections } from './vehicle-directions.js';
import { auditAsset } from './audit-asset.js';
import { whatNext } from './what-next.js';
import { kitAddPart } from './kit-add-part.js';
import type { Recipe } from './recipe.js';

export type { Recipe, RecipeStep, StepOutcome, RecipeContext } from './recipe.js';

export const RECIPES: Recipe[] = [newProp, newCharacter, addAnimation, fixLoop, vehicleDirections, auditAsset, whatNext, kitAddPart] as unknown as Recipe[];

export function recipe(id: string): Recipe {
  const r = RECIPES.find(x => x.id === id);
  if (!r) throw new Error(`No recipe "${id}". Recipes: ${RECIPES.map(x => x.id).join(', ')}`);
  return r;
}
