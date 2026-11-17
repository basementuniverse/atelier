# 14. Widgets in the conversation

In Claude Desktop's chat, some of Atelier's results come with a small interactive view right in the conversation: frames you can play, candidates you can pick, a review card, the queue with ticks and a budget, spend meters, and the export playing through the real game packages. Picking and reviewing then need no browser: you click in the conversation, and Claude carries on. This page covers:

- where widgets show, and how to connect Atelier so they do;
- what each widget does;
- picking and reviewing without the web app;
- the widget preview page, for trying widgets in any browser.

## How it works

- **Widgets are extras.** Every tool still returns the same text and images it always did. A client that renders widgets (an "MCP Apps" host) also shows the view; any other client, such as Claude Code in a terminal, shows the text, and everything works through the web app's links as before.
- **Atelier asks the client.** When Claude connects, the client says whether it renders widgets. Only then do `human_pick` and `human_review` tell Claude to let you answer in the conversation; otherwise they give the URL and Claude waits with `job_wait`.
- **Nothing is stored in the widget.** Anything you do in one goes through Atelier's tools into the same files and database as the web app, so the conversation, the web app and the widget always agree.
- **Old widgets know they're old.** Scroll back to an earlier pick and it says "Already answered" instead of letting you pick twice. A frame viewer whose asset has changed since says so, and shows the frames as they are now.
- **Frames come as pictures, not links.** A widget runs in a sandbox that can't reach the web app, so it fetches the frames it shows through Atelier itself. It needs no network access.

## Where widgets show

| Where you talk to Claude | Widgets? |
| --- | --- |
| Claude Desktop, chat (Atelier added as a local server) | Yes |
| Claude Desktop, Code tab | Not known yet: if a result has no view, the text and links work as before |
| Claude Code in a terminal | No: text and links |

To use them, add Atelier to Claude Desktop's chat for the game you're working on, as [SETUP.md](../SETUP.md) step 6 describes ("Claude Desktop chat, for widgets"). The chat has no project folder, so the config names the game with `--project`. Add one entry per game.

## The widgets

| Tool | The widget |
| --- | --- |
| `contact_sheet`, `normalise_frames`, `preview_gif` | **Frame viewer:** every animation and direction, played at its fps; pause and step; zoom; the pivot and baseline; a strip of the frames with contact frames ticked |
| `qa_report` | The frame viewer with the QA issues: frames a warning names are marked red in the strip, and clicking an issue jumps to its animation and direction |
| `generate_variations`, `human_pick` | **Candidate picker:** click one (or press 1–n), add a note, Use candidate. From a `human_pick`, None of these is there too |
| `human_review` | **Review card:** the frames playing, then Approve, Request changes or Reject with notes. Pivot, baseline and attachment points stay in the web app, behind a link |
| `extract_objects { dryRun: true }` | **Object picker:** each object found, ticked; untick the ones you don't want, name the rest, and cut them out (free) |
| `task_list` | **Queue plan:** the queued tasks with estimates, ticks and a budget; the estimate and which tasks fit update as you tick. Run selected puts them first in the queue and starts the run |
| `usage_report` | **Spend:** this session, today, a queue run and all time, against their caps |
| `usage_balance` | **Balances:** a bar per provider meter, with Refresh |
| `export_asset` | **Export preview:** the exported sheet loaded through `content-manager` → `texture-atlas` → `sprite` and every animation and direction played, as the game will play it |

Each widget has a link to the matching web app page, for anything it doesn't do.

## Recipe: pick and review without the browser

> Using Atelier, make 4 variations of `**<chest>**`'s still and let me pick one, then normalise it and ask me to review it.

1. **`generate_variations`** shows the candidates. Claude calls **`human_pick`**, and the picker appears.
2. Click a candidate, add a note if you like, and press **Use candidate**. The pick goes into `raw/` at once, and a message ("I picked candidate #3 for chest: …") goes to Claude as if you'd typed it.
3. Claude normalises and calls **`human_review`**. Play the frames, write notes, and press **Approve**, **Request changes** or **Reject**. Claude gets the decision as a message and carries on.

Request changes from a widget goes straight to Claude, who's in the conversation, rather than into the queue as a task.

If the widget doesn't appear, the result still has the web app's link: open it, answer there, and ask Claude to collect it with `job_wait`.

## Recipe: start a queue run from the plan

> Using Atelier, what's queued?

**`task_list`** shows the plan. Untick what should wait, type a budget, and press **Run selected**: the ticked tasks move to the front of the queue in the order shown, and "Using Atelier, complete the queued tasks … within a budget of $…" goes to Claude, which then works through them as [page 9](9-tasks.md) describes.

## Recipe: cut out only some objects

> Using Atelier, show me the objects in `**<tavern>**`'s layers.

**`extract_objects { dryRun: true }`** shows each object with a tick and a name field. Untick the shadows and duplicates, name the rest (`table`, `stool`…) and press **Cut out**. That runs `extract_objects` again with `only` (the objects you kept, by number) and `names`. You can ask for the same thing in words: "cut out objects 1, 3 and 4 as table, stool and lamp".

## The widget preview page

The web app has a page that shows any widget as Claude Desktop would, in a browser: open `/widgets` on the web app (for example `http://127.0.0.1:4903/widgets`). Pick a tool, give its arguments as JSON, and press **Run**:

- the left side shows what the model sees (the text and images);
- the right side shows the widget, in a sandboxed frame like the real one;
- the log underneath lists what the widget did: the tools it called, and the messages it would have sent to Claude ("to Claude, as the user: …").

It runs only free tools (`contact_sheet`, `qa_report`, `human_pick`, `export_asset`…), never a paid one, so it's safe to try on a real project. A pick or review made there really happens, as it would in the web app.

## The export preview in the web app

The same player is the web app's **Export preview** page: on an asset that has been exported, press **Export preview** at the top of its page (or open `#/export/<id>`). It plays the last export through the packages the game uses: the game's own `node_modules` first, then `ATELIER_GAME_COMPONENTS`, then the published packages.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| No widgets in Claude Desktop's chat | Check Atelier is in the chat's config (SETUP step 6) and restart Claude Desktop. Hosts cache widgets until they restart, so after updating Atelier restart it too. |
| A widget says "Waiting for Atelier…" and stays that way | The host didn't hand it the result. Ask Claude to run the tool again; the text result above it has everything. |
| "Already answered" | You (or the web app) answered that request already. It's the old copy of the widget. |
| The export preview says the packages came from unpkg | The game doesn't have them installed and `ATELIER_GAME_COMPONENTS` isn't set, so it plays the latest published ones. Install them in the game to see exactly what it runs. |
| The export preview shows a tileset error | Tilesets play in their HTML preview (`exports/<id>/<id>.preview.html`), which draws them with `tile-map`. |

Back to the [guide's contents](README.md).
