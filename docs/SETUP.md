# Setting up Atelier

Follow these steps once per machine, then once per game. Commands assume Atelier lives in `~/Projects/atelier`.

## 1. Check prerequisites

```bash
node -v    # needs v20.12 or newer (process.loadEnvFile)
npm -v
git --version
```

If Node is older, install a current LTS (e.g. `nvm install --lts`).

## 2. Put the repo under git and push it to GitHub

The Phase 0 files were copied in without a `.git` folder, so initialise it yourself:

```bash
cd ~/Projects/atelier
git init -b main
git add -A
git commit -m "Phase 0: Atelier MCP server scaffold"
```

Then create the private GitHub repo. Either:

- **With the GitHub CLI:** `gh repo create atelier --private --source=. --push`
- **On github.com:** New repository → name `atelier` → **Private** → don't add a README → create. Then:

  ```bash
  git remote add origin git@github.com:<your-user>/atelier.git
  git push -u origin main
  ```

Check that `.env` is **not** in the commit (`git ls-files | grep env` should list only `.env.example`).

## 3. Install, build and test

```bash
cd ~/Projects/atelier
npm install      # installs dependencies and builds dist/ (the "prepare" script)
npm run prepare  # only if ignore-scripts=true or for some other reason the "prepare" script wasn't run automatically
npm test         # 18 tests, no network needed
npm link         # puts the `atelier` command on your PATH
atelier          # prints help
```

If `npm link` needs root on your system, either fix npm's global prefix (`npm config set prefix ~/.local`, with `~/.local/bin` on your PATH) or skip linking and use the absolute-path form in step 6.

## 4. Create the credentials file

All keys go in **one file: `~/Projects/atelier/.env`**. It is gitignored.

```bash
cp .env.example .env
```

Open `.env` in an editor. Each provider has one line. Paste each key right after the `=`, with no quotes and no spaces. Real environment variables override the file, and `ATELIER_ENV_FILE=/path/to/file` moves it.

After any change, `atelier status` shows which keys Atelier can see (`true`/`false`). It never prints the keys.

### 4a. PixelLab (needed now)

1. Go to <https://www.pixellab.ai> and sign in or create an account.
2. Check the plans. The free tier gives trial generations. PixelLab's docs say MCP/API use needs an active subscription, and the API is billed per call. Pick the lowest plan that includes API access if the free tier is refused.
3. Open your account page (also linked from <https://www.pixellab.ai/mcp>) and copy your **API token**.
4. In `.env`: `PIXELLAB_API_KEY=<token>`
5. Test it:

   ```bash
   atelier balance
   ```

   You should see your credits or generations as JSON. A `401` means the token is wrong; a `402` means you are out of credits.

### 4b. Ludo.ai (Phase 1; you can set it up now)

1. Go to <https://ludo.ai>, sign in, and pick a plan that includes **API access**. Not every plan does; check the pricing page. API usage always spends credits, even on "unlimited" plans.
2. In the app, open **API Settings**: sidebar → *Developer Tools* → *API Settings*, or user menu → *Account Settings* → *API*.
3. Enter a name (e.g. `atelier`) → **Create key** → copy it now. **It is shown only once.**
4. In `.env`: `LUDO_API_KEY=<key>`

Atelier doesn't call Ludo yet, so there's nothing to test until Phase 1.

### 4c. OpenAI (Phase 1; you can set it up now)

ChatGPT Plus doesn't include API access. The API is billed separately, pay as you go.

1. Go to <https://platform.openai.com> and sign in.
2. **Verify your organisation.** This is required for the GPT image models: *Settings → Organization → General → Verify Organization*. Image access can take 30–45 minutes to appear after verification.
3. **Add credit.** Go to *Settings → Billing*, add a payment method, and buy a small amount of credit (e.g. $5–10).
4. **Set a spending limit.** Go to *Settings → Limits* and set a monthly budget, with an email alert below it.
5. **Create a key.** Go to *API keys* → **Create new secret key** → name it `atelier`. Keep it in the default project, or make an `atelier` project for separate usage tracking → copy it.
6. In `.env`: `OPENAI_API_KEY=sk-...`

### 4d. Optional settings

- `REPLICATE_API_TOKEN`: Phase 2 (layer decomposition). Get it from <https://replicate.com/account/api-tokens>.
- `ATELIER_GAME_COMPONENTS=/home/gordon/Projects/game-components`: preview pages fall back to these `build/` files when a game has no `node_modules` copy of the packages.

## 5. Prepare a game project

In the game repo, make sure the packages Atelier exports for are installed:

```bash
cd ~/Projects/my-game
npm i @basementuniverse/content-manager @basementuniverse/texture-atlas @basementuniverse/sprite
```

Then create the `art/` folder. Claude can do this through the `project_init` tool, or you can run:

```bash
atelier init --render pixel        # or painted / prerendered-3d
```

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

Desktop apps often don't inherit your shell's PATH (common with nvm). If the server fails to start, use absolute paths. Find them with `which node`:

```json
{
  "mcpServers": {
    "atelier": {
      "command": "/home/gordon/.nvm/versions/node/v22.x.x/bin/node",
      "args": ["/home/gordon/Projects/atelier/dist/cli.js", "mcp", "--project", "/home/gordon/Projects/my-game"]
    }
  }
}
```

**Check it:** ask Claude to "run Atelier's project_status". It should report `initialised: true` and `pixellab: true` under keys.

## 7. First run: the Phase 0 gate

Ask Claude something like:

> Using Atelier: set the style guide prompt prefix to "<your game's look>". Create a character asset `hero` (64×64, 8 directions) described as "<description>". Generate it, then animate a walk cycle (8 frames, concrete pose beats), normalise the frames, show me the contact sheet, and export it.

What happens:

1. `generate_character` returns a contact sheet of the standing poses. Mirrored directions show "⇋w" etc.
2. `animate_from_prompt` generates the non-mirrored directions only. If it takes longer than the timeout, Claude calls `asset_collect` later.
3. `normalise_frames` reports drift. The blue cross is the pivot (where `sprite.position` lands) and the red line is the baseline.
4. `export_asset` writes `art/exports/hero/`.

Open `art/exports/hero/hero.preview.html` in a browser. Every animation and direction should be playing.

**If it didn't work first time**, that's expected: PixelLab's responses haven't been seen live yet. Keep `art/assets/hero/sources/` and tell Claude in Code mode to fix the parsing from it (see SPEC.md §9.1).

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
cd ~/Projects/atelier
git pull
npm install        # rebuilds dist/
```

Then restart the MCP server: restart Claude Code, or toggle the server in Desktop.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `PIXELLAB_API_KEY is not set` | The key is missing from `~/Projects/atelier/.env`, or the server was started before you added it. Restart it. |
| `HTTP 401` | Wrong or expired key. |
| `HTTP 402` | Out of credits or generations. |
| `HTTP 429` / `529` | Too many concurrent jobs. Wait, then `asset_collect`. |
| "Still running at PixelLab" | Normal for slow jobs. Ask Claude to run `asset_collect` for the asset. |
| "returned no images" / missing directions | A response shape mismatch. The raw responses are in `art/assets/<id>/sources/<genId>/`. Hand that folder to Claude to fix. |
| Preview page is blank | Open the browser console. If the scripts didn't load, install the packages in the game or set `ATELIER_GAME_COMPONENTS`. |
| Server won't start from Desktop | Use the absolute-path config in step 6. |
| Garbled MCP output | Something wrote to stdout. Atelier logs only to stderr; check any local changes. |
