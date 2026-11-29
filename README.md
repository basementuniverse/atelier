<p align="center"><img src="https://raw.githubusercontent.com/basementuniverse/atelier/main/web/atelier-logo.png" alt="Atelier" width="200"></p>

Atelier is a local [MCP](https://modelcontextprotocol.io) server that lets Claude make 2D game art with you: characters, animations, props and tilesets that all look like they belong to the same game.

AI image generators draw one good picture. A game needs hundreds that match, with the feet on the same line, the same size in every direction, in a format the engine loads. Atelier does that part:

- **One look for the whole game.** A style guide, palette and reference images go into every prompt.
- **Consistent frames.** Every asset has a fixed canvas, pivot and baseline, and every frame is fitted to them.
- **Checks before you see it.** Walk cycles, seams, stray pixels, off-palette colours and proportions are measured.
- **You decide.** Claude asks you to pick, review, paint a mask or move a joint, in a small web app or in the conversation.
- **Money under control.** Every paid call is checked against a budget before it's sent, and its cost, prompt and response are kept.
- **Game-ready exports.** Sprite sheets, atlases, tilesets with autotiling, collision shapes and normal maps, with a preview page that plays them.

Drawing is done by services you have accounts with: **PixelLab** (pixel art), **Ludo** (painted and 3D-looking art), **OpenAI**, **Replicate** and **fal**. You need a key for at least one of them to generate art. Importing, processing, checking and exporting art you already have is free and needs no key.

> **Atelier is young.** It's version 0.x, and parts of it haven't been used much outside its own tests. [What has been tested](docs/guide/README.md#what-has-been-tested) lists which routes have been run against real accounts and which are experimental.

## Quick start

You need [Node.js](https://nodejs.org) 22.13 or newer, and an MCP client. Atelier is developed with [Claude Code](https://docs.claude.com/claude-code) and Claude Desktop.

```bash
npm install -g @basementuniverse/atelier
atelier env
```

`atelier env` creates `~/.config/atelier/.env` and tells you where it is. Paste in the API keys you have. Then, in your game's folder:

```bash
atelier init --render pixel
claude mcp add atelier -- atelier mcp
```

Use `--render painted` or `--render prerendered-3d` for those styles. Now start Claude there and ask:

> Using Atelier, set the style guide's prompt prefix to "16-bit fantasy, muted earth tones, chunky readable silhouettes". Then make a 32×32 prop called `barrel`, a weathered oak barrel with iron hoops: generate 4 variations, let me pick, then normalise, check and export it.

The **[quick start](docs/guide/quickstart.md)** takes you through a first asset, with or without an API key. (The unscoped `atelier` package on npm is an unrelated project: always use `@basementuniverse/atelier`.)

## Documentation

| | |
| --- | --- |
| [Quick start](docs/guide/quickstart.md) | Your first asset, in about ten minutes |
| [Setup](docs/SETUP.md) | Installing, API keys, connecting Claude Code and Claude Desktop, troubleshooting |
| [Guide](docs/guide/README.md) | Recipes with example prompts, for every part of Atelier |
| [Tool reference](docs/guide/reference.md) | Every tool, with its main parameters |
| [Playbook](docs/playbook.md) | What works with each provider, which Claude reads too |
| [Architecture](docs/ARCHITECTURE.md) | How it's built, for contributors |

## What it can do

| | |
| --- | --- |
| **Characters** | Every direction from one design, in pixel art, painted or 3D-looking styles; walks and attacks; one style across a cast |
| **Animation** | From a prompt, between key poses, from shared skeletons, from motion capture, or as a cut-out the game moves at runtime |
| **Props and scenes** | Matching sets, icons, and cutting the objects out of a mockup while keeping its layout |
| **Tilesets** | Autotiling terrain, platforms, hexes, roads, building kits, and importing sheets you have |
| **Finishing** | Outlines, shadows, hit flashes, silhouettes, recolours, collision shapes, normal maps, painted art to pixel art |
| **3D as a stand-in** | A 3D model of an asset, rendered at your game's camera in 8, 16 or 32 directions; rigged, it plays motions |
| **Character kits** | Many people from a few bodies, one bare head and parts |
| **Working together** | A task queue you fill in the web app, art reviews, recipes, and a Claude assistant beside every page |

## What it exports

`export_asset` writes a PNG sheet, a JSON content list and an HTML preview. The content list is made for the [`@basementuniverse`](https://www.npmjs.com/search?q=%40basementuniverse) packages (`content-manager`, `texture-atlas`, `sprite`, `tile-map` and `animation`), small TypeScript libraries for HTML5 canvas games:

```ts
const hero = new Sprite(ContentManager.get('hero-sprite'));
hero.animation = 'walk';
hero.direction = 'sw';
```

With another engine, use the sheet directly: it's a uniform grid, one cell per frame at the asset's canvas size, with one row per animation and direction. [Review and export](docs/guide/6-review-export.md#export) describes every file.

## Safety and privacy

- **It runs on your machine.** The server and web app listen on `127.0.0.1` only, and the web app needs a token that Atelier's own links carry.
- **What leaves your machine:** the prompts and images of each generation go to the provider that draws it. The optional web app assistant sends its conversations to Anthropic. Preview pages load the `@basementuniverse` packages from unpkg when your game hasn't installed them, and the Motions page shows Meshy's clip previews from its site. Atelier collects nothing itself: there is no telemetry.
- **Keys** stay in one file, outside your games.
- **Spending** is capped for every new project ($5, 100 Ludo credits and 100 PixelLab generations a session; double that a day). Change the caps on the web app's Settings page or in `art/atelier.json`. Games set up without caps have none until you add them.
- **A game you clone can't run programs** through Atelier, or start work by itself.

Art you generate is covered by each provider's own terms, so read them before you ship. In particular, **PixelLab forbids using its output to train other AI models**.

## Contributing

Bug reports are welcome: [open an issue](https://github.com/basementuniverse/atelier/issues). For a provider problem, the files in `art/assets/<id>/sources/` show what was sent and returned; check them for anything private first. [Architecture](docs/ARCHITECTURE.md) explains the code.

```bash
git clone https://github.com/basementuniverse/atelier.git
cd atelier
npm install
npm run build
npm test                 # no network, no keys
npm run typecheck
npm run check:package    # what npm would publish is complete
npm run smoke            # install the packed package in a temp folder and use it
```

## Licence

[MIT](LICENSE)
