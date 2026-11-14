# The task queue

**Covers:** writing tasks for Claude in the web app while no conversation is running, ordering and pricing a batch, having Claude do them all with one prompt, and accepting or reopening what comes back.

**Why use it:** without the queue, every change starts as a message, one conversation at a time, and feedback you give when nobody is waiting goes nowhere. With it, you can look through a game's assets in the web app, line up a session's worth of changes, and hand them over in one go, with a budget.

**Status:** built and tested offline. The tasks carry words and references today. Annotations, masks and paint-overs drawn in the web app are Phase 6, but `task_get` already draws them when a task has them.

## How it works

Three kinds of work wait for someone:

| | Who asks | Who does it | Where it lives |
| --- | --- | --- | --- |
| Job (`gen_…`) | Claude | a provider | the database |
| Human request (`hum_…`) | Claude | you | the database, shown in the Inbox |
| Task (`tsk_…`) | you | Claude | `art/tasks/<id>/`, checked in with the game |

A task goes **draft → queued → claimed → review → done**. Claude can also set it **blocked** with a question, and you can **cancel** it at any time.

- **You write and queue it** on the Queue page, or with **New task** on an asset.
- **Claude claims it** in a later conversation, does the work, and leaves it **in review** with a summary.
- **You accept it**, or **reopen it with a note**, which puts it back in the queue for the next run.

Everything Claude generates while it holds a task is tagged with the task. The History page has a Task column, and the task's page lists what was done and what it cost.

## Recipe: write a task

In the web app, open an asset, stop playback on the frame that's wrong, and click **New task**. The form starts with that asset, animation, direction and frame. Or click **New task** on the Queue page.

- **Kind:** `edit` (change frames), `regenerate` (redo an animation or a direction), `animate` (add an animation: type its new name), `variations` (options to pick from), `pose`, `brief` (a new asset) or `note` (anything else).
- **Scope:** which animation, directions and frames the task covers. Leave them empty for all of them.
- **Instructions:** what to change and how it should look. Claude never rewrites these. It answers in the task's thread.
- **References:** drop in a concept, an earlier design or a screenshot. They're saved in the task's `refs/` folder.
- **Claude may:** `auto` (generate, normalise and QA, then leave it for review), `candidates` (stop at a pick for you), or `plan` (spend nothing: write a plan and an estimate first). The project default is `tasks.defaultMode` in `atelier.json`, which starts as `auto`.
- **Spend at most:** a cap for this task alone. A paid call that would go over it is refused, and Claude asks you instead.
- **After:** tasks that must be finished first.

Click **Queue it**, or **Save as draft** to queue it later.

**Request changes counts too.** If you answer a review with **Request changes** after the conversation that asked for it has stopped waiting, your notes become a queued `edit` task, so the next run picks them up.

## Recipe: run the queue

On the Queue page, drag the tasks into the order you want, tick some (or none, for all of them), type a budget and click **Copy prompt**. Paste it into a conversation with Atelier connected:

> Using Atelier, complete the queued tasks within a budget of **$<2>**.

Clients that list MCP prompts also offer **complete-queued-tasks**, with `budgetUsd`, `assetId`, `limit` and `tasks`.

Claude then:

1. **Plans** with `task_list`: the queue in your order, with an estimate each, and which tasks fit the budget. Tasks waiting on another task are skipped.
2. **Works** through each task: `task_claim`, `task_get` (which shows Claude the frames, references and anything drawn on them), the normal tools, then normalise, QA and `task_complete`. It submits every task's provider jobs before collecting them, so slow providers overlap.
3. **Reports** what's waiting for your review, what's blocked and why, and what was spent.

Claude doesn't stop to ask you anything mid-run. A question blocks that task and Claude moves on.

## Recipe: review the results

Finished tasks show up under **Waiting for you**, in the Inbox and on the Queue page. A task's page shows Claude's summary, what it spent, the frames **before and after**, and any pick it left for you.

- **Accept** closes it.
- **Reopen with note:** write what still needs changing in the thread box first. The task goes back in the queue with your note, and the next run picks it up.
- **A blocked task** shows Claude's question (or its plan, in `plan` mode) at the top. Write your answer and click **Answer and queue**.

## Estimates and budgets

Every estimate is labelled as one. It's the median of recent spend for the same kind of job and provider, per direction, times the directions the task covers. With no history, it uses list prices: OpenAI's per-image prices, Replicate's and Ludo's published credits. Without either it says "unknown". A `plan` task is free.

Three budgets apply to a queue run, on top of the per-session ones in [Jobs and costs](7-jobs-costs.md#budgets):

| Budget | Set by | Holds |
| --- | --- | --- |
| The run's budget | the prompt (`budgetUsd`) | for that run. `task_claim` refuses a task whose estimate won't fit, and paid calls stop at the budget |
| `policy.maxUsd` | the task's "spend at most" | for that task |
| `budgets.perDayUsd`, `perDayUnits` | `atelier.json` | for the calendar day, across restarts |

> Set Atelier's daily budget to **$<5>** and **<200>** Ludo credits.

## Files

```
art/tasks/<id>/task.json      the task: what you asked, the thread, the result
art/tasks/<id>/refs/          references you dropped in
art/tasks/<id>/mask.png       (Phase 6) the area that may change: white = change
art/tasks/<id>/paintover.png  (Phase 6) your rough paint over a frame
art/.atelier/snapshots/<id>/  the frames when Claude claimed it, for before/after (not checked in)
```

`task.json` has a `rev` that goes up on every write. If the web app and Claude both change a task at once, the second write is refused and the page asks you to reload, so nothing is overwritten.
