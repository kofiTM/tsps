# Boss bots (server custom)

Bot teammates that fight bosses with the player. Not OSRS. Nex was first (`server/plugins/bosses/nex/Bots.Nex.js`);
every later boss uses the same bots, personalities and memory from `server/plugins/bosses/bossbots/`.

## What is shared (`bossbots/`)

| File | What it holds |
| --- | --- |
| `Roster.BossBots.js` | The 104 bots and their personalities (16: four to nine bots each, `scammer` the newest with four). A name is one personality for life, at every boss. `chatIconsOf` gives the ironman bots their helmet (five Ironmen, four Hardcore); `voiceOf` lets a personality with few lines of its own speak in another's voice (the scammer in the pker's). |
| `Memory.BossBots.js` | The drop book (`data/saves/boss-bot-drops.json`), chat memory (`boss-bot-chats.json`), deaths (`boss-bot-deaths.json`) and each bot's cash made (`cashOf`, `addCash`). |
| `Chatter.BossBots.js` | Pre-boss and post-boss life chat, the same at every boss, worded for the boss they're at. |
| `Bosses.BossBots.js` | Every boss the bots go to, by memory key (`nex`, `tob`, `cox`, `toa`): its name and dream drop, for `{boss}` / `{unique}` in shared lines and naming where a bot died. |
| `Kit.BossBots.js` | Picking a free bot (`freeName`: never one already in another fight) and saying a line as a player does (`speak`). Filling every charged item to full (`charge`, `FULL_CHARGES`). |
| `Crowd.BossBots.js` | Group lines worded for who's there: "you all" one-to-one with one other, "you two" with two. |
| `TopicsA/B/C.BossBots.js` | Pre-boss topics per personality: ice-breakers, hobbies, travel, deep questions, food, films, bucket lists, dreams, life experiences, curiosities. |
| `Post/PostB.BossBots.js` | Post-boss topics per personality: how the kill went, what's next, winding down. |
| `Deaths.BossBots.js` | Death talk per personality: a line as it dies, its excuse before the next kill (owning it), teammates' replies, lines on its human's death, and deaths remembered from earlier trips. |
| `DeathsMore.BossBots.js` | More death talk per personality, added onto `Deaths.BossBots`'s own: excuses (`{cause}`), replies to anyone's excuse, and lines on a teammate's death (`{name}`, `{cause}`). |
| `Scam.BossBots.js` | The scammer personality's talk: asking if loot is ffa, hinting it won't split, and - with a rare - scamming the trade, then the team's anger (`talk(scammer, others, owner)`). |
| `GeTrip.BossBots.js` | A bot's rare sold and split, for any boss: the team house-teleports out, lands at the Grand Exchange one by one, the bot with the rare private messages the owner, sells it to a clerk and trades the owner their share (a real trade), then hands the others theirs and they log off. Nex uses it; the Theatre keeps its own copy (`tob/Split.TheatreOfBlood.js`). |

The drop book keeps each bot's last 100 kills per boss section (a boss key, or a key and a team size:
`nex`, `nex [duo]`). Dry and lucky are judged over every boss together (the bot's `overall` section), so a bot
that got a rare at one boss is not dry at the next. `Memory.lastRare(bot)` gives its latest rare and where.

Deaths (`boss-bot-deaths.json`): each bot's last 20 deaths at every boss (`Memory.recordDeath`, `lastDeath`), and
every death of its human it was there for (`recordHumanDeath`, `lastHumanDeath(bot, human, boss)`), so it can bring
them up the next time. A boss records what killed someone (Nex: `Fight.noteHit`'s last hit) and talks about it first
thing before the next kill (Nex: `Team.deathTalk`).

Chat memory: each boss's own chats don't repeat within 20 kills of that boss; the life chat (section `all`)
doesn't repeat within 20 kills of any boss.

Shared lines never name one boss: `{boss}` is the boss they're at, `{BOSS}` the same shouted, `{unique}` /
`{UNIQUE}` its dream drop (`Bosses.BossBots`). A line that only fits one boss starts with its tag
(`"[nex] who stood in the smoke again?"`) and only comes up there. `tests/boss-bots.test.cjs` plays a bot
through Nex and the Theatre of Blood and checks all of this.

What each boss keeps for itself: its gear and supplies (Nex: `KITS`), its fight code and tactics for every
mechanic (and for a raid, every room's boss), and its own talk table for its specials.

## Outside `bossbots/`

| File | What it holds |
| --- | --- |
| `server/plugins/bosses/BossBotKills.plugin.js` | Off-screen kills: now and then a roster bot gets a kill at a random boss the bots don't fight with you, rolled from that boss's real drop table, written only into its drop book (section = the boss's name). `::botkill [bot name]` (owner). Log: `logs/boss-bot-kills.log`. |
| `server/plugins/npcs/NpcDrops.plugin.js` | The events `BossBotKills` uses: `npc-drops:bosses` (every boss with a drop table) and `npc-drops:roll-unattended` (one kill with nobody there). A boss's rare drop is world news. |
| `server/plugins/npcs/DropNews.NpcDrops.js` | The world news line: "News: <name> received a drop: <item> from <source>!", with "(in kofi's raid)" for a bot. |
| `server/plugins/interface/BossHud.plugin.js` | An optional `name` over the boss's hitpoints bar. |
| `server/plugins/bots/behaviours/spawn/PlayerFactory.PlayerBots.js` | `createBotPlayer`, which every boss team spawns its bots through (the PlayerBots runtime's); `options.gender` picks the look (0, male, for now: the female void top doesn't draw yet). |
| `server/tests/boss-bots.test.cjs` | Plays a bot through Nex and the Theatre of Blood: drop book, deaths, chat memory, `freeName`. Run `node --test tests/boss-bots.test.cjs` from `server/`. |

Saves (all in `server/data/saves/`): `boss-bot-drops.json`, `boss-bot-chats.json`, `boss-bot-deaths.json`
(shared); `nex-bot-drops.json`, `nex-bot-chats.json` are Nex's old files, read once into the shared ones (`importOnce`) and not written again.

## Every boss team

| Boss | Its bot files | How the team comes | Commands (developer) | Log |
| --- | --- | --- | --- | --- |
| Nex | `server/plugins/bosses/nex/Bots.Nex.js` (team, tactics, `KITS`), `Talk.Nex.js` and `Voices.Nex.js` (its talk table), `Escape.Nex.js`; hooks in `Fight`, `Instance`, `Chamber`, `Loot`, `Specials`, `Attacks`, `Common.Nex.js`; `docs/nex.md` | Asked for with `/lft 4`, `/lft 2` or `/lft 1` in Nex's Grouping channel (`GroupFinder.Nex.js`): they wait at the Ancient Barrier and go in with their player. Private fights only, never the public chamber | `::nexgear` | `logs/nex-bots.log` (`NEX_BOTS_LOG=0` turns it off) |
| Theatre of Blood | `server/plugins/minigames/tob/Bots.TheatreOfBlood.js` (team and every room's tactics), `BotKits.TheatreOfBlood.js` (gear), `King.TheatreOfBlood.js` (King of TOB: the Theatre's own tank, his own personality, not on the roster), `Split.TheatreOfBlood.js` (the Theatre's GE split, and `Payback` for a share owed to an owner who logged out), `VaultTalk.TheatreOfBlood.js`; hooks in every room's file; `docs/tob-bots.md` | Four bots with whoever enters, every time (a team size choice comes later) | `::tobenter`, `::tobroom`, `::tobloot`, `::tobkillbot [name]` | `logs/tob-bots.log` |
| Tombs of Amascut | `server/plugins/minigames/toa/Bots.TombsOfAmascut.js` (team, following, chat), `BotKits.TombsOfAmascut.js`, `Gear.TombsOfAmascut.js`, `Chat.TombsOfAmascut.js`, and a file per boss: `AkkhaBots`, `ApmekenBots`, `CrondisBots`, `HetBots`, `ScabarasBots`, `WardensBots` (`.TombsOfAmascut.js`) | The lobby's entrance with no party: "Join with bots" - four bots (two melee, a ranger, a mage). The Het puzzle play is off for now | `::toaenter <7\|4\|2> <entry\|all\|testing>` | `logs/toa-bots.log` |
| Chambers of Xeric | `server/plugins/minigames/cox/Bots.ChambersOfXeric.js` (team, loot), `RoomBots.ChambersOfXeric.js` (combat rooms), `TektonBots`, `OlmBots`, `PuzzleBots` (`.ChambersOfXeric.js`) | Asked at the entrance (five bots only, for now). Uses the Tombs' bot factory and kits; the first melee bot wears King of TOB's scythe set. Loot is always a purple for now | `::coxenter` | `logs/cox-bots.log` |
| Nex: Angel of Death | `server/plugins/bosses/aod/Fans.AngelOfDeath.js`; the fight's bot cues `docs/aod-cues.md` | The fans walk the idle arena with you and talk. The fight's own team (`Bots.AngelOfDeath.js`) isn't written yet | `::aod1` (fans), `::aodbots` (two test bots) | - |

## Adding bots to a new boss

1. Add the boss to `Bosses.BossBots` (key, name, dream drop). Make the boss's bot file (`Bots.<Boss>.js`),
   following `Bots.Nex.js`: `Kit.init(api)` in its attach, a bot from `Kit.freeName("<Boss> Helper")`, every
   line said with `Kit.speak`. Personalities from `Roster.BossBots` (`BOT_PERSONAS`); never a list of its own.
   Its own gear sets for the boss.
2. Start the boss's loot memory: `const DROPS = Memory.dropBook("<boss key>")`, and a rare test of its own
   (its uniques, like Nex's `RARE_DROP`). On each kill: `DROPS.record(bot, items, rare, variant)`. Use
   `DROPS.dryFor(bot)` / `DROPS.luckyFor(bot)` for moaning and bragging.
3. Its own chat memory: `const CHATS = Memory.chatMemory("<boss key>")`; `CHATS.fresh(list, key)` picks a line
   not had lately, `CHATS.kill()` after each kill, with `Chatter.kill()` too.
4. Pre-boss mode, before the kill: `Chatter.conversation("pre", starter.persona, others.map((bot) => bot.persona), "<boss key>")`
   and queue the lines (`who` -1 is the starter, else the index in `others`). Post-boss mode, after the loot talk:
   the same with `"post"`.
5. Deaths: name what killed someone the boss's way, call `Memory.recordDeath` (and `recordHumanDeath` for each bot
   there when its human dies), and talk about it first in the next pre-boss chat with `Deaths.BossBots` lines.
6. The boss's own talk table (like `Talk.Nex.js` and `Voices.Nex.js`): one entry for every personality in
   `Roster.BossBots.PERSONAS` - lines, solo, open, reply, follow, loot, dry, lucky, rareSelf, rareSeen, plus its
   heal, hit, prison and banter reactions where the boss has them. Check every personality has every list.
7. A new personality: add it to `PERSONAS` and give it bots in `BOT_PERSONAS`, then a talk entry at every boss and
   in `TopicsA/B`, `Post` and `Deaths`.

## Rules every boss team follows (kofi, 2026-11-02)

- **Fully charged on spawn.** Every item a bot makes (worn or carried) goes through `Kit.charge(name, item)`
  (bossbots/Kit): scythes, Tumeken's shadow, Sanguinesti, tridents, serpentine helms, toxic staff,
  obligator, blood fury, blowpipe (darts and scales). A new charged item goes in `FULL_CHARGES`.
- **One bot, one place.** `Kit.freeName(helper, preferred)` never hands out a name already logged in
  anywhere; `preferred` is a boss's own bot (King of TOB), used only when free.
- **Drops talked about once.** The drop book is shared by every boss. A rare is bragged about once and a
  dry streak moaned about once - the boss calls `DROPS.told(bot, "lucky" | "dry")` right after the line -
  then it's forgotten (the rare's name dropped, the dry count started afresh).

## Chambers of Xeric bots: styles by room (2026-11-26)

`RoomBots.ChambersOfXeric.js` picks each room's target, style and prayer. Corrected against the Wiki's equipment notes and the monsters' own defences (`Monsters.ChambersOfXeric.js`); the original is in `server/backups/cox-bots-styles-2026-11-26/`:

- **Vanguards:** every bot was hitting each one with its strongest defence. Now the melee one takes Magic, the ranged one melee, the magic one Ranged.
- **Shamans, Mystics, Muttadiles:** everyone uses Ranged (the melee bots stood in the shamans' bites on brews the whole fight, `logs/cox-bots.log`).
- **Tightrope:** the Deathly rangers first under Protect from Missiles, then the mages under Protect from Magic.

Not played in game yet.
