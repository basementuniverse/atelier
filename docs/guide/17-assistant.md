# 17. The assistant, art reviews and unattended runs

Claude can work inside the web app too, beside whatever page you have open, and the task queue can run without any conversation. This page covers:

- the **Ask Claude** panel: what it knows, what it can do, and how paid calls wait for you;
- art reviews: what numbers can't check, judged by eye, with **Fix this** beside each finding;
- running the queue with no conversation open: **Run the queue now**, `atelier work`, and a nightly run.

The panel needs an Anthropic API key ([SETUP](../SETUP.md#anthropic)); unattended runs need Claude Code. Art reviews work from any Claude conversation, free. The panel and unattended runs are [experimental](README.md#what-has-been-tested).

## The Ask Claude panel

Click **Ask Claude** in the header. The panel opens on the right and stays open from page to page; your conversations are kept, newest first, in its menu.

**What it knows.** Each message carries where you are: the page, the asset, the frame in the viewer (stage, animation, direction, frame) and any marks you've drawn on it, with the asset's stage and next steps. So "why is this one flagged?" or "make the strap I marked thinner" mean what you'd expect.

**What it can do.** Explain what's on screen, say what to do next, fill in a task or a brief, open pages (it takes you there), run recipes, and call any of Atelier's tools.

> What should I do next with this asset?

> Review this asset's art.

> Make the hat I marked as #2 red, then show me.

**Spending.** Free tools run at once. When a call would spend money at a provider, it stops before anything is sent, and the panel shows the call with its estimate:

- **Approve** runs it. Budgets apply as everywhere; one call can make several requests (one per direction, say), each checked against them.
- **Decline** spends nothing; Claude hears that you declined and carries on without it.

A recipe with a paid step waits the same way, with the recipe's own estimate. A recipe that needs judgement becomes a task in the queue instead.

**Costs.** The assistant's own API use is billed by Anthropic, apart from a Claude subscription. The panel shows today's spend against its cap and this conversation's total. It's in the ledger as `anthropic`, capped by **Assistant per day** on the Settings page (`assistant.perDayUsd`, $5 by default) and by the budgets. The model (Claude Opus 5.5) and its effort (medium) are set there too: higher effort thinks harder and costs more.

**Stop** ends a reply mid-way. **New** starts a fresh conversation: long ones cost more per message, as each carries what came before.

## Recipe: an art review

> Using Atelier, review `<hero>`'s art.

`qa_report` checks what can be measured. **`qa_review`** (free) is for the rest, judged by eye:

- light from the wrong side;
- a shape that reads as something else at game size (a hat that reads as a bowl);
- a detail lost in one direction (stripes, buttons, what's held);
- proportions that change between directions;
- a direction drawn from another camera;
- the outline or detail drifting from the references;
- a kit part sitting wrong on the head.

1. `qa_review { assetId }` returns the contact sheets (up to three animations), the style and asset references, and a rubric built from the style guide: the light, the camera, the palette, what to avoid, and a kit's slot rules.
2. Claude judges them with its own eyes, then calls `qa_review` again with its **findings**: each a severity (error, warn, note) and a numbered box or pin on a frame, with a note saying what's wrong and what would fix it.
3. The findings are kept on the asset (the last review replaces the one before) and drawn on their frames. The asset's **Overview** tab lists them under **Art review**, each with **Fix this**, which queues an edit task scoped to that frame with the mark on it.

In a Claude conversation the client's vision does the judging, free. In the panel, the assistant does, at its API cost.

## Recipe: run the queue with nobody watching

Queue tasks as usual ([page 9](9-tasks.md)), then on **Work → Queue** type a budget and click **Run the queue now**. Claude Code runs headless in the game project with only Atelier's tools allowed, works through the queue with the same protocol as the complete-queued-tasks prompt, and reports. The card shows each step as it happens and the report at the end. **Stop** ends it.

From a terminal:

```bash
atelier work --budget 3
```

To run it every night, set **Run the queue daily at** on the Settings page (e.g. `02:30`). It applies to this machine only (kept in `~/.config/atelier/schedules.json`, never in the game's repo). While the web app is running, a run starts at that time each day if anything is queued. Results wait on Work for your review in the morning.

- The budget caps provider spend (the run's `task_list { budgetUsd }`); Claude Code's own use is billed to your Claude account.
- A run uses this install of Atelier and your own Claude Code settings. The game's `.mcp.json` and `.claude/` settings aren't loaded, so a game's repo can't choose what runs.
- A run never waits on a human step: a task that needs you is blocked with its question.
- Only one run at a time. One whose process stopped without finishing is marked failed.

## Troubleshooting

| You see | Do this |
| --- | --- |
| "The assistant needs ANTHROPIC_API_KEY" | Add the key to Atelier's `.env` ([SETUP](../SETUP.md#anthropic)) and restart the MCP server or `atelier web` |
| "The assistant has spent $… today, its cap" | Raise **Assistant per day** on the Settings page, or carry on tomorrow |
| "A paid call is waiting for your answer" | Approve or Decline the call in the panel before sending another message |
| "Stopped after 30 steps" | Say "carry on"; or ask for something narrower |
| "Nothing is queued" | Queue tasks first (Work → Queue) |
| A run failed with "couldn't start claude" | Install Claude Code and sign in, or set `ATELIER_CLAUDE` in `.env` to its path |
| A run failed at once | Open its log on the card: often Claude Code isn't signed in |

Back to the [guide's contents](README.md).
