# Setting up Atelier

Follow these steps once per machine, then once per game. Once it's set up, **[the guide](guide/README.md)** teaches you how to use it, with recipes and example prompts.

## 1. Check prerequisites

```bash
node -v    # needs v22.13 or newer (node:sqlite); v24 LTS recommended
npm -v
git --version
```

If Node is older, install a current LTS (e.g. `nvm install --lts`).

## 2. Install Atelier

```bash
npm install -g @basementuniverse/atelier
atelier          # prints help
```

If a global install needs root on your system, fix npm's global prefix (`npm config set prefix ~/.local`, with `~/.local/bin` on your PATH), or use `npx @basementuniverse/atelier` wherever these pages say `atelier`. Always include the scope: the unscoped `atelier` on npm is an unrelated package.

## 3. Or run it from source

```bash
git clone https://github.com/basementuniverse/atelier.git
cd atelier
npm install
npm run build    # npm install does this too, unless ignore-scripts is set
npm test         # no network needed
npm link         # puts the `atelier` command on your PATH
```

## 4. Create the credentials file

All keys go in **one file**, outside every game's repo. Create it with:

```bash
atelier env      # creates ~/.config/atelier/.env, readable only by you, and prints where it is
```

Open it in an editor. Each provider has one line. Paste each key right after the `=`, with no quotes and no spaces. Real environment variables override the file. Atelier uses the first of these:

1. the file `ATELIER_ENV_FILE` names;
2. `.env` in the config folder: `ATELIER_CONFIG_DIR`, else `$XDG_CONFIG_HOME/atelier`, else `~/.config/atelier`;
3. when that doesn't exist, the `.env` in a git checkout of Atelier (never inside an installed package, which an update replaces).

After any change, `atelier status` shows which keys Atelier can see (`true`/`false`). It never prints the keys.

### 4a. PixelLab (pixel art)

1. Go to <https://www.pixellab.ai> and sign in or create an account.
2. Check the plans. The free tier gives trial generations. PixelLab's docs say MCP/API use needs an active subscription, and the API is billed per call. Pick the lowest plan that includes API access if the free tier is refused.
3. Open your account page (also linked from <https://www.pixellab.ai/mcp>) and copy your **API token**.
4. In `.env`: `PIXELLAB_API_KEY=<token>`
5. Test it:

   ```bash
   atelier balance pixellab
   ```

   You should see your credits or generations as JSON. A `401` means the token is wrong; a `402` means you are out of credits.

### 4b. Ludo.ai (painted and pre-rendered styles)

1. Go to <https://ludo.ai>, sign in, and pick the **Pro** or **Studio** plan. Only these include the API. API usage always spends credits, even for actions that are unlimited in the web app.
2. In the app, open **API Keys**: sidebar → *Developer Tools* → *API Settings*, or user menu → *Account Settings* → *API*.
3. Enter a name (e.g. `atelier`) → **Create key** → copy it now. **It is shown only once.**
4. In `.env`: `LUDO_API_KEY=<key>`
5. Test it:

   ```bash
   atelier balance ludo
   ```

   You should see your available credits and `"api_access": true`. A `403` means the plan has no API access.

Until the key is set, painted projects fall back to OpenAI, and pixel projects use PixelLab.

### 4c. OpenAI (fallback; props, painted stills and masked edits)

ChatGPT Plus doesn't include API access. The API is billed separately, pay as you go.

1. Go to <https://platform.openai.com> and sign in.
2. **Verify your organisation.** This is required for the GPT image models: *Settings → Organization → General → Verify Organization*. Image access can take 30–45 minutes to appear after verification.
3. **Add credit.** Go to *Settings → Billing*, add a payment method, and buy a small amount of credit (e.g. $5–10).
4. **Set a spending limit.** Go to *Settings → Limits* and set a monthly budget, with an email alert below it.
5. **Create a key.** Go to *API keys* → **Create new secret key** → name it `atelier`. Keep it in the default project, or make an `atelier` project for separate usage tracking → copy it.
6. In `.env`: `OPENAI_API_KEY=sk-...`

OpenAI can't report a prepaid balance to API keys. To get a balance bar anyway, add what you topped up and when to `.env`:

```bash
OPENAI_PREPAID_USD=10
OPENAI_PREPAID_SINCE=2026-10-20
```

Atelier then shows the prepaid amount minus the OpenAI spend it recorded for that game since that date (its cost ledger, from token usage), marked as an estimate. It doesn't see spend from other games or other apps. For the real figure, also create an **admin key** (*Settings → Organization → Admin keys*, read-only is enough) and add `OPENAI_ADMIN_KEY=sk-admin-...`: Atelier then subtracts the organisation's spend from OpenAI's Costs API instead. Top up again → update both values.

### 4d. Replicate (taking mockups apart; background removal fallback)

Replicate runs the models Atelier uses to split a mockup into layers (`qwen/qwen-image-layered`), to measure depth for normal maps (`chenxwh/depth-anything-v2`) and, when no other provider is set up for it, to remove backgrounds (`bria/remove-background`). It's pay as you go, billed by the run.

1. Go to <https://replicate.com> and sign in (GitHub or email).
2. **Add billing.** Go to *Account → Billing* and add a payment method or prepaid credit. A layer split costs about $0.07 (4 layers); a background removal about $0.02; depth about $0.001 a frame. Under $5 of credit, Replicate allows only 6 runs a minute. Atelier waits for it, but anything done frame by frame goes slowly, so $5 or more is worth it.
3. **Create a token.** Go to <https://replicate.com/account/api-tokens> → **Create token** → name it `atelier` → copy it.
4. In `.env`: `REPLICATE_API_TOKEN=r8_...`

Replicate has no balance endpoint, so `atelier balance` shows a note instead of a bar. Atelier prices each run from Replicate's list prices (marked as estimates in the ledger), so `budgets.perSessionUsd` still caps it. Outputs are deleted an hour after a run finishes; Atelier downloads them straight away, but a job left pending for over an hour has to be run again.

### 4e. fal.ai (3D models from images)

fal runs the image → 3D models `generate_model` uses: TRELLIS.2 (the default, about $0.30 a model, textured), Hunyuan3D v2 (about $0.48 textured) and SAM 3D Objects (about $0.02, which also returns the object's pose). Without it, `generate_model` falls back to Ludo's `prop` (4 credits) and `hero` (15) models. Everything after the model (fitting, rendering 32 directions, normals, the Model page) is free and needs no key.

1. Go to <https://fal.ai> and sign in.
2. **Add credit.** Go to *Dashboard → Billing* and add a payment method or prepaid credit.
3. **Create a key.** Go to <https://fal.ai/dashboard/keys> → **Add key** → name it `atelier` → copy it (it looks like `<id>:<secret>`).
4. In `.env`: `FAL_KEY=<id>:<secret>`

fal has no balance endpoint for keys, so `atelier balance` shows a note instead of a bar. Atelier prices each model from fal's list prices (marked as estimates in the ledger), so `budgets.perSessionUsd` still caps it. To use another fal model, map a name to its endpoint id in the style guide: `providerStyle.fal.endpoints`.

### 4f. Optional settings

- `ATELIER_LIBRARY_DIR=/path/to/library`: where the motion library shared by every game lives (Phase 8). Default `~/.local/share/atelier/library` (or `$XDG_DATA_HOME/atelier/library`). Motions are in its `motions/` folder, one JSON file each; back it up, or keep it in a private repo, since it's yours across games. Leave it unset to use the default. If you do set it, use an absolute path or one starting with `~/`; Atelier refuses a relative path, because it would land inside whichever game Atelier is running from. `ATELIER_STATE_DIR` (the list of running web apps, default `~/.local/state/atelier`) follows the same rule.
- `ffmpeg` on the PATH (or `ATELIER_FFMPEG=/path/to/ffmpeg`): optional. With it, the mannequin videos `animate_transfer_motion { motion }` sends Ludo are MP4; without it they're animated GIFs. `sudo apt install ffmpeg` on Ubuntu.
- **Blender** (optional, Phase 14): with it, models can be rendered into frames by Cycles, with soft light and the model's own soft shadow (the Recycling Centre's `render_glb.py` look), instead of the built-in renderer. Install it (`sudo snap install blender --classic` on Ubuntu, or from <https://www.blender.org/download/>); version 4 or later. Atelier finds it as `ATELIER_BLENDER=/path/to/blender` in `.env`, else `blender` on the PATH. A game's `atelier.json` can't choose the program. Then set `"render": { "engine": "blender" }` in `atelier.json` (or ask Claude to), or pick Blender per render on the Model page. Without it, everything works on the built-in renderer.
- `ATELIER_GAME_COMPONENTS=/path/to/game-components`: preview pages fall back to these `build/` files when a game has no `node_modules` copy of the packages.

### 4g. Checking balances

```bash
atelier balance            # a bar per provider: what's left of the allowance, and when it renews
atelier balance --json     # the same, plus each provider's raw response
```

The web app's dashboard shows the same bars. Balance checks are free at every provider.

### 4h. Budgets (check before the first paid run)

Budgets live in each game's `art/atelier.json`. A new project starts with caps of $5, 100 Ludo credits and 100 PixelLab generations per session (one MCP server process), and twice that per day. Projects made before 29 Nov 2026 have none until you set them. Ask Claude to change them, e.g. "set Atelier's budget to $3 per session and 100 Ludo credits", or edit the file:

```json
"budgets": {
  "perSessionUsd": 3,
  "perSessionUnits": { "ludo:credits": 100, "pixellab:generations": 30 },
  "usdPerUnit": { "ludo:credits": 0.02 },
  "perDayUsd": 5,
  "perDayUnits": { "ludo:credits": 200 }
}
```

A unit with no `usdPerUnit` rate counts as $0 against the dollar caps, which is why units have caps of their own. `usdPerUnit` turns Ludo credits (and PixelLab subscription generations, if you like) into dollars for the USD cap and the dashboard. Work the value out from your plan's price ÷ credits. Once a cap is reached, paid calls are refused until you raise it or restart the server. `perDayUsd` and `perDayUnits` are caps per calendar day, added up from the ledger, so they hold across restarts: keep them if you'll run the [task queue](guide/9-tasks.md) unattended.

### 4i. Anthropic (the web app's assistant, optional)

The web app's **Ask Claude** panel (Phase 15) calls the Anthropic API directly. API use is billed apart from a Claude subscription, by the token: a short exchange about a page costs a few cents; a long one with many tool calls, a dollar or more. Everything else in Atelier works without it.

1. Go to <https://platform.claude.com>, sign in, and add credit under *Billing*.
2. **Create a key.** *Settings → API keys → Create key*, name it `atelier`, copy it (it starts `sk-ant-`).
3. In `.env`: `ANTHROPIC_API_KEY=sk-ant-…`, then restart the MCP server or `atelier web`.

The assistant uses Claude Opus 5.5 by default, at medium effort. Its spend goes in the ledger as `anthropic`, capped at $5 a day (`assistant.perDayUsd`) as well as by the budgets; change the model, effort and cap on the web app's Settings page. Provider calls it makes count against the budgets as usual, and each paid one waits for your Approve in the panel.

**Unattended queue runs** (`atelier work`, and Run the queue now on Work → Queue) use Claude Code instead: install it (<https://docs.claude.com/claude-code>) and sign in once with `claude` (`ATELIER_CLAUDE=/path/to/claude` in `.env` if it isn't on the PATH; on Windows, give the path to `claude.exe`, as a `claude.cmd` can't be started). A run loads your own Claude Code settings but not the game's (`.mcp.json`, `.claude/settings.json`), and a daily run is turned on per machine, so a cloned game can't start programs or runs by itself. They're billed to your Claude account or API key the way Claude Code is; Atelier caps only the provider spend.

## 5. Prepare a game project

In the game repo, make sure the packages Atelier exports for are installed:

```bash
cd ~/Projects/my-game
npm i @basementuniverse/content-manager @basementuniverse/texture-atlas @basementuniverse/sprite
```

Then create the `art/` folder. Claude can do this through the `project_init` tool, or you can run:

```bash
atelier init --render pixel        # or painted / prerendered-3d
atelier init --render pixel --mirror generate   # draw every direction instead of flipping
```

**Mirroring.** By default the east-facing directions (e, ne, se) are flipped copies of the west-facing ones. They are never generated, which saves credits, but the flip swaps left and right: a staff in the right hand ends up in the left. If your characters are mostly one-sided (weapons in one hand, a cape over one shoulder), set `defaults.mirror` to `"generate"` in `art/atelier.json` (or use `--mirror generate`) so every direction is drawn. Either way you can choose per asset ("make the hero draw every direction"), and Claude warns when a character it just generated doesn't look symmetric. With PixelLab, switching an asset to `generate` afterwards reuses the east views PixelLab already drew; only animations cost more.

**Canvas sizes.** Pixel art can use small canvases (32–64 px). Painted and 3D styles are drawn at about 1024 px and shrunk to the canvas, so at 64×64 most of the detail is lost: use 128 or more.

Check `art/` into the game's git. `art/.gitignore` already excludes the bulky `assets/*/sources/` downloads.

## 6. Connect Atelier to Claude

Atelier serves **one game per server**, and that game is the folder Claude is working in.

**Claude Code (terminal):**

```bash
cd ~/Projects/my-game
claude mcp add atelier -- atelier mcp
```

**Claude Desktop (Code mode) or any client that reads project config:** commit a `.mcp.json` at the game root:

```json
{
  "mcpServers": {
    "atelier": { "command": "atelier", "args": ["mcp"] }
  }
}
```

Desktop apps often don't inherit your shell's PATH (common with nvm). If the server fails to start, use absolute paths. Find them with `which node` and `npm root -g` (Atelier is in `@basementuniverse/atelier` there):

```json
{
  "mcpServers": {
    "atelier": {
      "command": "/path/to/node",
      "args": ["/path/to/atelier/dist/cli.js", "mcp", "--project", "/path/to/my-game"]
    }
  }
}
```

**Claude Desktop chat, for widgets:** Atelier's widgets (picking, reviewing, the queue plan and the export preview inline in the conversation: [guide page 14](guide/14-widgets.md)) show in Claude Desktop's chat. The chat has no project folder, so add one server per game, naming the game with `--project`. Open **Settings → Developer → Edit Config** (`claude_desktop_config.json`) and add:

```json
{
  "mcpServers": {
    "atelier-my-game": {
      "command": "/path/to/node",
      "args": ["/path/to/atelier/dist/cli.js", "mcp", "--project", "/path/to/my-game"]
    }
  }
}
```

Then quit and reopen Claude Desktop (it reads the file on start, and keeps widgets cached until it restarts). Each game's server starts that game's web app on its own port, so two games can be open side by side. Everything works in clients without widgets too: they show the text results and the web app's links.

**Check it:** ask Claude to "run Atelier's project_status". It should report `initialised: true`, your keys (`pixellab: true`, …) and a `webApp` link such as `http://127.0.0.1:4903/?token=…`. In Claude Desktop's chat, "show me Atelier's usage report" should also show the spend meters as a widget.

### The companion web app

The MCP server also serves a small web app on `127.0.0.1`. Each game gets its own port, worked out from the project's path (somewhere in 4870–4969), so its URL stays the same between sessions. It has a dashboard (spend, caps, balance bars, jobs), an inbox of things waiting for you, a gallery for picking variations, an asset page with playback, onion skin, and click-to-place pivot, baseline and attachment points, a mask painter for marking the part of a frame an edit may change, a style guide page, and the history of every generation and operation.

- **Open it from a link Atelier gives you** (from Claude, or printed by `atelier web`). The link carries a token that lets that browser in, so other users and programs on your machine, and other sites, can't use the app or spend with your keys. The browser remembers it for that game: bookmarks and open tabs keep working, across restarts too. Opened without it, the page says so. Tokens are in `~/.local/state/atelier/tokens/`, readable only by you; delete one to make every browser need a new link. Treat a link like a password.
- Claude gives you the link and opens it in the desktop app's built-in browser when it needs you (`human_pick`, `human_review`, `human_mask`). You can also open it yourself in any browser.
- With several games open, the project name at the top of the page is a switcher: it lists the other running games and how many requests are waiting in each. The Inbox also says when something is waiting in another game.
- With no MCP server running, `atelier web` (in the game folder) serves it on its own. If the game's web app is already running, `atelier web` just prints its link.
- **Export preview** on an exported asset's page plays the export through the real packages; `/widgets` shows any of Atelier's widgets as Claude Desktop would, for trying them without it (free tools only).
- To pin the port or turn the web app off, set `web.port` / `web.enabled` in `art/atelier.json`. Games set up before 29 Oct 2026 have `"port": 4870` in that file; delete the line to get the per-game port.

## 7. First runs

These walk through what Atelier does, one provider at a time. PixelLab, Ludo and OpenAI have been run live; `decompose_layers` hasn't, so a response-shape detail may need fixing there (SPEC.md §9.4 lists the unknowns).

### 7a. Pixel character (PixelLab)

In a game with `render: pixel`, ask Claude something like:

> Using Atelier: set the style guide prompt prefix to "<your game's look>". Create a character asset `hero` (64×64, 8 directions) described as "<description>". Generate it, animate a walk cycle (8 frames, concrete pose beats), normalise, run QA, then ask me to review it. When I approve, export it.

What happens:

1. `generate_character` returns a contact sheet of the standing poses. Mirrored directions show "⇋w" etc. If the character doesn't look symmetric, Claude says so and asks before animating. For a stocky or stylised body, ask for PixelLab `proportions` (e.g. "short legs, broad shoulders", or the `chibi` preset).
2. `animate_from_prompt` generates only the directions that aren't mirrored. If it takes longer than the timeout, Claude calls `job_wait` later.
3. `normalise_frames` reports drift. The blue cross is the pivot (where `sprite.position` lands) and the red line is the baseline.
4. `qa_report` / `qa_walk_cycle` check foot contacts, the loop seam, silhouette wobble, detached specks (`clean_strays` removes them) and mirroring. The first walk QA records the foot-contact frames it finds on the asset.
5. `human_review` opens the asset page in the built-in browser. Scrub through the frames, tick the contact frames, and drag the pivot if needed. Then approve, or request changes with a note.
6. `export_asset` writes `art/exports/hero/`. Open `hero.preview.html` to see every animation playing.

### 7b. Painted character (Ludo, or OpenAI for stills)

In a game with `render: painted`, the same request routes to Ludo:

1. `generate_character` draws the front view, then rotates it into the other directions. Ask for `generate_variations` + `human_pick` first if you want to choose the look from several candidates.
2. `animate_from_prompt` animates each direction's standing pose into a sprite sheet, which is sliced into frames. Ludo picks the frame count (4, 9, 16…); keep it and change the fps rather than resampling, which can make the loop hitch.
3. Normalise, QA, review and export as above.

### 7c. Taking a mockup apart (Phase 2, needs Replicate)

This needs credit on the Replicate account. Without it, `decompose_layers` stops with `HTTP 402` and charges nothing.

Put a mockup or concept image of a scene in the game, e.g. `art/style/refs/tavern.png`, and ask Claude something like:

> Using Atelier: decompose `art/style/refs/tavern.png` into 8 layers as a scene asset `tavern`, described as "a wooden table, a round stool, a tall barrel, stone floor and timber walls", show me what objects it would extract, then extract them as props with sensible names, normalise and export them.

1. `decompose_layers` creates the `tavern` scene asset and splits the image into layers (4 by default, up to 8), returning a sheet of them. The description decides the split: list everything you want apart. If two things stay joined, try another seed.
2. `extract_objects` with `dryRun` lists the objects it would cut out of the layers, and what it skipped and why: backgrounds, faint shadows and glows, and a second copy of an object. Pieces close together (a lamp and its flame) stay one object. Claude then extracts them for real, naming each one. Every object becomes a single-direction prop asset standing on its baseline.
3. Normalise and export as usual. If the mockup was drawn bigger than the game, pass `scale` (e.g. 0.5) when extracting.

To fix part of a frame, ask Claude to have you paint a mask: `human_mask` opens the mask painter, and the saved mask goes to `edit_image`.

### 7d. Effects, variants and collision (free, local)

Once an asset is normalised, ask for finishing touches, e.g. "give `hero` a dark outline and a ground shadow, a white hit flash for the walk, a red palette swap called `hero-red`, and a feet collision box":

- `outline` and `drop_shadow` are baked into every frame; `hit_flash` adds `walk-hit` (the game switches to it for a frame or two); `palette_swap` makes `hero-red`, a separate asset to export.
- They're stored on the asset, so re-normalising or regenerating keeps them. Leave a few pixels of canvas around the sprite for an outline, and below the baseline for a shadow.
- `collision_shape` is exported as a fourth content item, `hero-collision`. Open the preview page to see it drawn over every animation.

### 7e. Tilesets (PixelLab, or any sheet you have)

> Using Atelier: make a 16 px tileset `beach` of ocean water and sandy beach (terrains water and sand), normalise it, check the seams and export it.

- `generate_tileset` returns 16 tiles named by their corners (`water`, `sand`, `water-sand-0011`…). `qa_report` flags tiles that don't meet cleanly.
- `export_asset` writes `beach-tilemap` (tile-map options: the tiles as one layer, with a demo island) and `beach-autotile` (corner terrains → tile). Register `tileMapOptionsContentProcessor` as `tileMap` in the game; the preview page draws the demo with the real package.
- To use a tile sheet you already have: `import_tileset` with its tile size (and `spacing` / `margin` if the sheet has gaps). Mark tiles for the game with fields, e.g. "set `solid: true` on the wall tiles".
- For single tiles from Ludo or OpenAI: "generate a `moss` tile for `floor`" (`generate_image` with the tile's name).

**If something didn't work the first time,** keep `art/assets/<id>/sources/` and ask Claude in Code mode to fix the parsing from it. Every request, response and job payload is saved there.

### 7f. Skeletons (Phase 3, PixelLab)

This is the Phase 3 gate: two characters of different builds share one walk. A 4-way character generates three directions (`e` is a flip), so two of them cost 0.6 generations for the estimates and 18 for the walks, plus the characters themselves. Each direction takes about 2 to 5 minutes. Check your generations with `usage_balance` first, and try one character if you're short.

> Using Atelier, create characters `knight` (tall) and `goblin` (short and stocky), 64×64, 4 directions, with PixelLab. Make the humanoid skeleton and estimate both characters' joints, and show me the sheets.

Check the joints are on the body and that left (blue) and right (orange) aren't swapped, then:

> Show me the walk on both with `skeleton_render_guides`. If it looks right, animate both with `animate_from_skeleton`, normalise, run `qa_report`, and lay the skeletons over the frames (`over: raw`) so we can see how closely PixelLab followed them.

Keep the `sources/<genId>/` folders: their responses settle the open questions in SPEC.md §9.1.

### 7g. Cut-outs and normal maps (Phase 4, free)

Both work on any character that's already normalised, and cost nothing:

> Using Atelier: give `hero` normal maps and show me it lit. Then export it as a cut-out with the walk and idle, and show me the parts.

- `normal_map` returns the frame under three lights, and `export_asset` then adds `hero-normals.png`.
- `export_cutout` needs rest poses (7f). It returns the parts in colours and the walk, and adds a second canvas to the preview page. Install `@basementuniverse/animation` in the game. [The guide](guide/8-skeletons.md#recipe-animate-at-runtime-with-a-cut-out) has the game code.

### 7h. 3D models and any number of directions (Phase 7, fal or Ludo)

Making the model is the only paid step (about $0.30 on fal). Take an asset whose `stand/s` still is drawn, e.g. a car prop, and ask:

> Using Atelier: make a 3D model of `car`, fit it to the still, show me the fit, then render it in 32 directions at the game's camera and show me the frames.

1. `generate_model` sends the larger original behind the still to fal's TRELLIS.2 (or Ludo with `provider: "ludo"`) and keeps the GLB in `art/assets/car/models/`. It returns the model from 8 directions.
2. `model_fit_view` (free) finds the pitch, turn and scale the still was drawn at. The overlay shows the source in red, the render in blue and where they agree in white.
3. `generate_rotation { method: 'model', directionPreset: 'yaw-32' }` (free) renders every direction with one scale and normalises them. Give the asset room under its pivot first: the model's ground point is the pivot, and its near side reaches below it.
4. Open the **Model** page from the asset page to orbit the model, set its front, see every direction, nudge the fit, or build a model from boxes. [The guide](guide/11-models.md) has the rest.

### 7i. 3D motions (Phase 8)

Importing and editing motions is free. Download a motion file (a BVH from the CMU mocap library, an FBX from Mixamo exported "without skin", a GLB or a VRMA) and ask:

> Using Atelier: import `~/Downloads/Sword And Shield Slash.fbx` into the motion library as `slash`, show it to me, then draw it on `hero` in all directions with animate_from_skeleton.

1. `motion_import` recognises the rig (Mixamo here), turns it to VRM's humanoid bones, finds its foot contacts and returns a sheet of a mannequin playing it. Mixamo files are marked not redistributable.
2. `skeleton_render_guides { motion: 'slash' }` (free) shows it on `hero`'s own rest poses first.
3. `animate_from_skeleton { motion: 'slash' }` draws it with PixelLab, as for a skeleton motion. The motion is copied into the game's `art/motions/`.
4. The **Motions** page in the web app lists the library, plays a motion on a mannequin and on any posed character, edits it, and takes dropped files.

### 7j. Animated 3D characters (Phase 9, Ludo or fal)

Rigging is the paid step (1 Ludo credit, or about $0.20 for Meshy on fal); after that, any library motion renders for free. Take a character with a model (7h) and ask:

> Using Atelier: rig `knight`'s model, then render the library's walk on it in 8 directions and give it normal maps.

1. `rig_model` sends the model to Ludo's humanoid rig and keeps the rigged GLB beside it. The result shows the rig from four directions.
2. `animate_from_model { motion: 'walk-8' }` renders every direction and frame with one scale, then normalises them; `normal_map { method: 'model' }` gives each frame its own normals.
3. For an animal, `rig_model { type: 'quadruped' }`, then `model_clip { preset: '<a walk from motion_presets>' }` and `animate_from_model { clip: … }`.
4. The **Model** page's Rig card plays any motion or clip on the rig.

### 7k. Widgets (Phase 10, free)

In Claude Desktop's chat (step 6), ask:

> Using Atelier, show me `hero`'s QA report, then let me pick from 4 variations of its still.

1. `qa_report` shows the frame viewer: every animation and direction playing, with the issues listed under it; clicking one jumps to its frames.
2. `generate_variations` (paid) shows the candidates; `human_pick` turns them into a picker. Click one and press **Use candidate**: the pick goes into `raw/`, and Claude gets "I picked candidate #n" as a message and carries on, with no `job_wait`.
3. `human_review`, `task_list`, `usage_report`, `usage_balance`, `export_asset` and `extract_objects { dryRun: true }` have widgets too.

Without Claude Desktop, open `/widgets` on the web app to see the same widgets in a browser.

## 8. Use the export in the game

Merge `art/exports/hero/hero.content.json` (three items) into the game's content list, then:

```ts
import ContentManager from '@basementuniverse/content-manager';
import { textureAtlasContentProcessor } from '@basementuniverse/texture-atlas';
import { Sprite, spriteOptionsContentProcessor } from '@basementuniverse/sprite';

ContentManager.initialise({
  processors: {
    textureAtlas: textureAtlasContentProcessor,
    sprite: spriteOptionsContentProcessor,
  },
});
await ContentManager.load([...content, ...heroContent]);

const hero = new Sprite(ContentManager.get('hero-sprite'));
hero.animation = 'walk';
hero.direction = 'se';
```

- **Different processor names or sheet URL?** If the game registers the processors under other names, or serves images from somewhere other than `./art/exports/`, edit `art/atelier.json` → `export.processors` / `export.imageUrlPrefix` and re-export.
- **Position:** the sprite's origin is the feet, so `hero.position` is where the character stands.

## 9. Updating Atelier

```bash
npm install -g @basementuniverse/atelier@latest
```

From source: `git pull`, then `npm install && npm run build`.

Then restart the MCP server: restart Claude Code, or toggle the server in Desktop.

**Upgrading from Phase 0:** Phase 1 needs Node 22.13 or newer. Pending jobs in `assets/*/pending.json` move into the new database automatically, and `art/.gitignore` gains `.atelier/*.db*`.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| A folder named `~` appears in a game | Older Atelier versions didn't expand `~` in `.env` folder settings such as `ATELIER_LIBRARY_DIR`. Update Atelier, move the folder's `.local/share/atelier/library` to `~/.local/share/atelier/`, then delete the `~` folder from inside the game (`rm -r ./~`, never `rm -r ~`). |
| `…_API_KEY is not set` | The key is missing from the credentials file (`atelier env` says where it is), or the server was started before you added it. Restart it. |
| `HTTP 401` | Wrong or expired key. |
| `HTTP 402` | Out of credits or generations. |
| `HTTP 429` / `529` | Too many concurrent jobs or requests. Atelier waits and retries until the timeout; anything still running stays pending for `job_wait`. |
| "couldn't be polled … still pending" | The provider was unreachable or rate-limited when the tool's timeout came. The job is safe; ask Claude to `job_wait` for it later. |
| "may or may not have reached …" | The connection dropped while a paid request was being sent, so Atelier didn't resend it. Check the provider's site (or `usage_balance`) before asking for it again. |
| "Open this page from a link" | This browser has no token for this game. Ask Claude for "Atelier's web app", or run `atelier web` in the game's folder, and open the link once. |
| Review/pick page shows nothing waiting | You're probably looking at another game's web app. Use the project switcher at the top, or open the URL Claude gave you. |
| "Still running" | Normal for slow jobs. Ask Claude to run `job_wait` for the job (or the asset). |
| "Budget reached" | Raise `budgets` in `art/atelier.json` (Claude: `project_config_update`) or restart the MCP server. The dashboard shows what was spent. |
| `Ludo … HTTP 403` | The Ludo plan has no API access (Pro or Studio only). |
| `OpenAI … HTTP 400` mentioning background | The model rejects transparent backgrounds; set `providerStyle.openai.model` to a 2.5 model. |
| `OpenAI … HTTP 403` | The organisation isn't verified for GPT image models yet. |
| Web app URL "unavailable" | `web.enabled` is false, or no port was free from the game's port to +20. |
| `No such built-in module: node:sqlite` | Node is older than 22.13. Upgrade it. |
| "returned no images" / missing directions | A response shape mismatch. The raw responses are in `art/assets/<id>/sources/<genId>/`. Hand that folder to Claude to fix. |
| Preview page is blank | Open the browser console. If the scripts didn't load, install the packages in the game or set `ATELIER_GAME_COMPONENTS`. |
| Server won't start from Desktop | Use the absolute-path config in step 6. |
| "may not be symmetric" | The character looks one-sided, but its east-facing directions are flips. Ask Claude to `asset_set_mirror` it to `generate` if that matters. |
| A prop has a dark box behind it, or QA says frames "fill their whole box" | The provider drew a backdrop. Ask Claude to `remove_background`, or regenerate. |
| Painted `w` characters face east | Generated before the rotation fix of 1 Nov 2026. Run `generate_rotation` again, and redraw their animations. |
| "detached specks" in QA | Small loose pixels (e.g. a sliver under the feet). Ask Claude to run `clean_strays`; check nothing intended (a sparkle) went too. |
| "changed since export" on an asset | It was edited after its last export. Export it again. |
| Garbled MCP output | Something wrote to stdout. Atelier logs only to stderr; check any local changes. |
| No widgets in Claude Desktop | Atelier must be in the chat's `claude_desktop_config.json` (step 6), and Desktop restarted after any change or update. The Code tab and Claude Code show text results instead; that's expected. |
