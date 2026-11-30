# Creator Studio: rules for AI agents

Read this before doing anything in this folder. It applies to every agent (Claude, Codex, Cursor and others);
`AGENTS.md` is the same text. Then read `docs/AGENT-GUIDE.md`, which has every command, how content reaches a game,
and how each kind of fault is found and fixed.

## What this is

A tool for a RuneScape private server owner. It makes and repairs custom items, armour, weapons, capes, NPCs, boss
models and animations, and ports items from an RS3 cache in the old-school style. The owner uses the app
(`Start Creator Studio.cmd`, http://localhost:4777). You use the command line, which is the same engine:

```
node cli.js help
```

Node 18 or newer. No packages to install. Do not run `npm install` here.

## Start every session with these (they change nothing)

```
node cli.js status      # mode, folders in use, what the server can load, problems
node cli.js setup       # the same, plus every server and cache found near the Studio
```

Read the answer before promising anything:

- `needsSetup: true`: there is no OSRS cache yet, so nothing works. Set folders first (below).
- `mode: "server"`: a port writes into the owner's game server.
- `mode: "standalone"`: there is no game server. A port writes files into `export/` and installs nothing.
- `capabilities`: what the owner's server has code to load. If `animations` is false, a custom animation will be
  written and will not play. Say so. Never tell the owner something is in their game when its capability is false.
- `rs3Cache: null`: no RS3 cache is loaded, so nothing can be ported from RS3 yet.

## Setting folders

```
node cli.js find                                  # look in Downloads, Desktop, Documents and the Studio's folders
node cli.js setup --server "<game server folder>" # the folder that holds data/definitions
node cli.js setup --osrs-cache "<folder>"         # a folder with main_file_cache.dat2 (when there is no server)
node cli.js setup --rs3-cache "<folder>"          # the RS3 cache to port from
node cli.js setup --standalone                    # work without a game server
```

Folders are checked before they are saved to `config.json`; a wrong one changes nothing and says why. Ask the owner
where their server or cache is if `find` does not turn it up. Do not guess a path.

## RS3 caches: check one, then load it

1. **What is accepted.** A cache in flat-file layout: numbered folders (`19`, `47`, `53`, `255` ...) full of `.dat`
   files. It may sit one or two folders below the folder you give. `.jcache` files from a game install and
   `main_file_cache.dat2` files are not read.
2. **Check it without loading it:** `node cli.js rs3check "<folder>"`. Read `verdict`:
   `works` (port from it), `partly` (read `problems`, port only what is unaffected, render before writing),
   `no` (do not port from it; `summary` says why, and `inside` lists any real cache found deeper in that folder).
3. **Load it:** `node cli.js setup --rs3-cache "<folder>"`, or put it in the Studio's `rs3-cache` folder, where it
   is found by itself. Then `node cli.js rs3check` again on the loaded cache and `node cli.js search rs3 <words>`.
4. **If it does not read**, `docs/AGENT-GUIDE.md` section 0.1 explains each part of the check and where in
   `lib/rs3.js` an unknown item code or model format is handled. Change the reader only when several items prove
   the byte layout; do not guess from one.

Only build 950 has been ported from. Tell the owner that when they load a different build.

## Rules that are not optional

1. **If a folder above this one has its own `CLAUDE.md` or `AGENTS.md`, read it first. Its rules win.**
2. **Dry run, look, then write.** Every command that changes a game is a dry run until you add `--write`. Read
   `problems` and `warnings`, then `render` the result and look at the picture, then write. A good measurement is
   not proof that something looks right.
3. **Write once.** A server under nodemon restarts when a `.json` is saved, and players are disconnected. Port
   several things in one command. Follow the owner's rule on asking first; if they have not given one, tell them
   before the first write.
4. **Check after writing:** `node cli.js restart-status`. Errors, or content missing in game: `node cli.js undo <key>`
   and tell the owner. `node cli.js ports` lists every change with its undo key.
5. **Never write into the game server by hand** when a Studio command can do it. The Studio backs up first and can
   undo; a hand edit cannot.
6. **Never delete anything** in a game server or a cache. Never open or change the server's saves.
7. **Never link into a server or cache**: no junctions, symlinks or hard links (`mklink`, `ln -s`, `cp -l`,
   `New-Item -ItemType Junction`), and nothing in a temp or scratch folder that points at them. Cleaning a scratch
   folder that held a junction has emptied a live server. A test copy is a real copy.
8. **Caches are the owner's game data.** Read them where they are. Do not copy one into this folder to pass on, and
   do not upload one anywhere.
9. **You cannot see the game.** Say plainly what you measured or rendered, and what still needs the owner's eyes.
10. **Be exact about what is built.** `docs/AGENT-GUIDE.md` section 12 lists what the Studio cannot do yet. Do not
    promise those.

## Common requests

| The owner asks | Where |
|---|---|
| "Port this RS3 weapon / armour / cape" | guide 5.1, 5.2, 5.3 |
| "Make a custom version of an item I already have" | guide 5.4 |
| "Recolour / paint it" | guide 5.5 |
| "Make a custom NPC" | guide 5.6 |
| "This armour stretches" | guide 5.7 |
| "This boss is a mess when it moves" | guide 5.8, 5.9 |
| "Make an animation" | guide 5.10 |
| "Load my RS3 cache" / "is this cache OK?" | above, and guide 0.1 |
| "It does not show up in game" | guide section 8 |

When something is unclear, or a rule here would have to be broken to finish, stop and ask the owner.
