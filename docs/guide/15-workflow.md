# 15. Stages, next steps and recipes

Every asset knows where it is in the work and what comes next. The routes that work best are recipes: a button in the web app, or a slash command in Claude. This page covers:

- the stages an asset goes through, and how Atelier tells which one it's at;
- next steps: what waits for you, what's broken or out of date, and the way forward;
- recipes, from the web app and from Claude, and what each one does;
- the web app's sections and the Asset page's tabs;
- the playbook Claude reads at the start of a session.

## Stages

An asset's stage is worked out from what's on disk and in its record. Nothing extra has to be kept up to date.

| Stage | Reached when |
| --- | --- |
| Concept | The record exists (perhaps with references) |
| Still | It has a still (its `stand`) facing its default direction |
| Directions | Every drawn direction has a still (flipped directions count through the one they're flipped from) |
| Model | Its 3D model is fitted to the still. Only for objects, and for other assets that have a model |
| Animated | Every animation on the record, or asked for in its brief, has frames in every drawn direction. A prop with no animations skips this |
| Checked | `qa_report` ran after the frames last changed, with no errors |
| Approved | You approved it (`status: approved`) |
| Exported | It's exported, and nothing changed since |

Tiles and tilesets skip Model and Animated. References and mockups have a short list of their own: Concept, Still (has images) and Approved.

The stages count in order: an approved asset whose frames changed after its QA goes back to the stage before Checked until QA runs again. `qa_report` keeps its last result on the asset (`qa`), so the stage can tell whether QA is older than the frames.

> What stage is `<hero>` at, and what does it need next?

`asset_get`, `asset_list` and `project_status` show each asset's stage, and the next stage with what it needs ("animated, needs walk in n").

## Next steps

> Using Atelier, what should I do next?

`next_steps` is free. It lists, most pressing first:

- **What waits for you:** picks and reviews, tasks to review, and tasks where Claude asks something.
- **What's wrong or out of date:** QA older than the frames, each QA error, an export older than the asset, a model with no fit or a poor one (below 85% overlap), a fitted camera far from the asset's own, a still the direction audit found drawn as another direction (more than 22.5° off), a direction one animation lacks that others have, and a loop drawn from a motion whose seam jumps more than 1.5 steps.
- **The way forward:** what takes each asset to its next stage, such as drawing its still, its other directions, a model, an animation, a QA check, your approval, an export. While a request or a recipe run for an asset is under way, its way forward waits.

Each line names the recipe or the web app page that deals with it. `project_status` shows the first ten.

## Recipes

| Recipe | Does | Where it runs |
| --- | --- | --- |
| `new-prop` | Variations → your pick → normalise → QA → your review → export | On the server (paid: needs a daily cap) |
| `new-character` | The stand still from the concept or references, every direction, then your review | A task for Claude |
| `add-animation` | A new animation in every drawn direction. With a rig: the seam checked, the motion played on the character's own model as Ludo's guide, small heads and seams redrawn (`qa` retries), then normalise and QA | A task for Claude |
| `fix-loop` | Keeps one whole cycle of a looping motion and spreads what's left of the seam across it. With `redraw`, also redraws what was drawn from it | On the server (free); with `redraw`, a task |
| `vehicle-directions` | The stills audited against the model (where each was really drawn), then every direction rendered from the model at its camera, normalised and QA'd. Without a model, the task makes one (a tournament, if it's worth it) | On the server when the model fits its still at 85% or more and the output isn't a redraw (free); otherwise a task |
| `audit-asset` | QA (with the mirror check), the export's state, and the next steps | On the server (free) |
| `what-next` | The project's next steps | On the server (free) |
| `kit-add-part` | A new part for a character kit: painted through its slot's masks on the bare head in each direction, cut, then swept ([page 16](16-character-kits.md)) | On the server (paid: needs a daily cap) |

**Templates** ([page 9](9-tasks.md#recipe-reuse-instructions-with-a-template)) can hold a recipe's inputs ("our carry-walk"): pick one in the recipe's form, or save what you typed as one.

**From the web app.** Recipes are buttons on Home, on Production's cards, and on the Asset page's tabs. Each button shows an estimate ("Add an animation ~13.5 credits (≈$0.14)", "Audit free"). A recipe that needs inputs beyond the asset opens a small form.

- **Free recipes run at once,** and the button says what they found.
- **Paid recipes that need no judgement run on the server,** through the same budget checks, ledger and history as Claude's calls. They only start while there's a daily cap (`budgets.perDayUsd`, on the Settings page; new projects have one, $10), so nothing can overspend while you're away. A run waits at each pick or review it asks you for, and carries on when you answer, in the web app or in a widget. **Work → Recipe runs** shows every run, its steps and where it waits. A waiting run can be stopped.
- **Recipes that need judgement become tasks** (kind `recipe`) in the queue, with your extra words if you give any. The next queue run does them ([page 9](9-tasks.md)). `task_get` shows Claude the recipe's steps with your inputs filled in.

**From Claude.** Every recipe is also an MCP prompt, so Claude Desktop and Claude Code list it as a slash command (`/new-prop`, `/add-animation`…), with its inputs as arguments. The prompt gives Claude the recipe's steps, naming the tools. Saying it in words works too:

> Using Atelier, add a carry-walk to `<body-visitor>` with the add-animation recipe: carrying a box in both hands at chest height.

**If a run stops:** a pick of none of the variations, QA errors, or a review asking for changes stops the run and says why. Changes asked for are queued as a task. A run whose process stopped mid-step is marked interrupted: anything it sent to a provider is collected by `job_wait`, and nothing is sent twice.

## The web app

The web app is laid out the way an art department works, with money and logs at the side:

| Section | Holds |
| --- | --- |
| **Home** | What needs you (requests, reviews, Claude's questions, QA fails, stale exports), the next steps with their buttons, recent work, and today's spend against the daily cap |
| **Direction** | The style guide and palette, the cameras per kind of asset, and the reference library |
| **Production** | Every asset on a board by stage, filtered by kind, each card with its next step. **New asset** and **New reference** start here |
| **Studios** | The Model page, Motions, Joints, and Character Studio for each kit ([page 16](16-character-kits.md)) |
| **Work** | Waiting for you, the queue (with **Run the queue now**), and recipe runs |
| **Ship** | Each asset's export state, **Export** per asset, **Export everything** (the combined content list), and the export preview |
| **Settings** | Budgets (the daily cap), the assistant and queue runs, notifications, keys, balances, the cost ledger, and History |

Old links (`#/queue`, `#/assets`, `#/model/<id>`…) still work: they open the new place. **Ask Claude**, at the right of the header, opens the assistant beside any page ([page 17](17-assistant.md)).

### The Asset page's tabs

The frame viewer stays at the top. Below it:

| Tab | Holds |
| --- | --- |
| Overview | The stages, the next steps, QA's last result with **Fix this** beside each issue, the references it's drawn from, and its recipes |
| Directions | Each direction's still (click one to show it), which are flips, and the candidate sets |
| Animations | Each animation, what it was drawn from, and the directions it lacks; **Add an animation**, and **Fix a loop** for one drawn from a motion |
| Model and rig | The model card, the rig, and **Directions from a model** |
| Finishing | Effects and variants, each with an on/off switch and a preview, plus normal maps, collision and pixelate |
| Export | Whether the export is current, **Export**, and the export preview |
| History | The asset's history |

**Fix this** beside a QA issue queues an edit task for Claude, scoped to the frames the issue names, with a box round the sprite on the frame it flags and the issue as its note.

**Turning an effect off** keeps it on the record but leaves it out when the frames are normalised (they're re-normalised at once). Turn it on again to bring it back. **Preview** shows that one effect alone on the frame in the viewer.

### Notifications

On the Settings page, tick **Notify me**. While the web app is open in a tab, the browser then tells you when a task is ready for review or Claude asks something, and when a recipe run finishes. Clicking the notification opens the page.

## The playbook

The [playbook](../playbook.md) is what testing with real providers taught: which 3D generator suits which body, Ludo's durations, the words that kept heads the right size, the carry prompt naming both hands, transparency with OpenAI, how to describe a scene for the layer split. Claude reads it as the resource `atelier://playbook`; the server's instructions point there at the start of every session.

## Troubleshooting

| You see | Do this |
| --- | --- |
| "… spends money: set a daily cap first" | Set **Per day, USD** on the Settings page, then press the button again |
| A recipe button opens a form | It needs more than the asset: fill in what it asks (only fields marked * are required) |
| "… is for prop, object … assets" | That recipe doesn't suit this kind of asset; the tabs only offer the ones that do |
| A run waits and nothing happens | It's waiting for you: **answer it** on Work → Recipe runs |
| An asset is at an earlier stage than you expected | Its frames changed after QA, or a direction or animation is missing. The Overview tab says what the next stage needs |

Next: [Character kits and the Studio](16-character-kits.md).
