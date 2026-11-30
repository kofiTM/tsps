# TzKal-Zuk Unchained

Server custom. A team fight against TzKal-Zuk outside the Inferno run, with a camera cutscene intro,
four phases, new attacks, helper bots and its own drop table. Code: `server/plugins/bosses/Zuk.plugin.js`
and `server/plugins/bosses/zuk/`. Every number, line and camera shot is in `zuk/data/zuk.json`, which is
read again on every `::zuk` / `::zukscene`, so the cutscene can be tuned without a restart.

## The story

It follows the Angel of Death's fight (docs/aod-fight.md). When she dies she tears open the ground and
flees to Mor Ul Rek (`aod:defeated`, emitted by `Fight.AngelOfDeath.end`; it sets `zuk:story-unlocked`
on each real player there, saved, for gating the fight later).

**Intro (about 70 seconds; `::zukskip` skips it).** The players followed her and watch from the south of the room.

1. The wounded Angel falls into the cavern: they broke her pillars, took her elements, humbled her.
2. She wakes TzKal-Zuk and tells him to burn the players for her: thieves who came for the Wand of the
   Praesul and the Imperium core, the two mightiest weapons of the ancients, with smoke, shadow, blood
   and ice all bound within them. He refuses: her ancient trinkets mean nothing to him.
3. She floods the room with ice (a blue flash, ice bursting outward) and threatens to drown the volcano in
   ice and water, every TzHaar frozen where they stand.
4. Then the bribe: destroy them, and she will ascend him to godhood. "...A god." He accepts.
5. She blasts his prison open, says she'll be watching, and rises out of sight.
6. The players are moved up behind the glyph; "Then you will all burn together!" The fight starts.

**The players win** (`cuts.outroWin`): she returns, furious that her "god" fell to the players, abandons
him, tells them the wand and the core stay with her, swears she will return, and is gone. Then the loot.

**The players lose** (`cuts.outroLoss`): the last real player standing is left on 1 hitpoint instead of
dying, and watches her keep her promise: "Rise as a god!" A white flash: "I... AM... ETERNAL!" Then out.

Lines show over the speaker's head and in the chatbox, coloured by speaker (`cutscene.nameColours`).

## Commands (developer)

| Command | What it does |
| --- | --- |
| `::zuk [bots]` | The fight: you and 0-4 helper bots (default 3), cutscene first |
| `::zukscene [bots]` | The cutscene only; Zuk stays idle after it |
| `::zukskip` | Skips the cutscene that's playing |
| `::zukend` | Ends the fight, everyone out, no loot |
| `::zukphase <n>` | Skips to phase 2, 3 or 4 |
| `::zukshot <n>` | Holds your camera on the intro's nth shot (cuts and pans), for tuning |
| `::zukcam` | Resets your camera |
| `::zukreload` | Reads `zuk.json` again |

## The arena

A private copy of Zuk's room at the Inferno's own coordinates, multi-combat. The glyph can't be attacked;
Zuk, the glyph and the healers are driven by the fight, not by the combat engine (as `Zuk.Inferno.js`).
A death is safe: out to the Inferno exit with everything kept (a bot logs out). Leaving by teleport,
logout or walking out removes that fighter; the arena closes when its last real player has left.

## The cutscene

A timeline in `cutscene.events`, each event on its tick. Camera events go to every real player.

| Event | Does |
| --- | --- |
| `focus` | The camera follows `on`: `"aod"`, `"zuk"` or `"glyph"`, or centres on `at` (`on: "tile"`). The player keeps their own zoom and angle. This is what the scenes use: no coordinates to tune |
| `camReset` | Camera back on the player |
| `fade` | `out: true` to black, `false` back in |
| `cut` | Free camera, instant `move` / `look` (`[x, y, height]`). Needs hand-tuned coordinates: unused for now |
| `pan` | Eases the camera to `move` / `look` over `cycles` (30 a tick) with `easing` |
| `arc` | Swings round `centre` to `to` at height `h` over `cycles` |
| `shake` | Camera shake for `ticks` (default 2), `slots: [[slot, random, sine, freq]]`. Keep amplitudes 2-3: shakes that never stopped made the camera go wild |
| `zukSpawn`, `zukAnim`, `zukSay` | Zuk appears (spawn anim), plays an animation, says a line |
| `rocks`, `glyphRest` | The prison rocks fall; the glyph moves to its resting spot |
| `aodSpawn`, `aodSay`, `aodAnim`, `aodFace` | The Angel of Death lands (`at`, her fall anim), speaks, animates, turns to a tile |
| `aodCast`, `aodLeave` | Her ice projectile at tiles `to`; she rises (9187) and is gone |
| `iceWave` | Ice bursting outward from `centre`, ring by ring (`radius`, `step`, `perTick`) |
| `flash` | A coloured screen flash (`colour` as an RGB number, `strength` 0-255) |
| `graphicOn` | A graphic on Zuk or her (`on`, `id`) |
| `place` | Everyone to `introStarts` (`set: "intro"`) or the fight's `starts` |
| `botsSay`, `message` | One or two bots say a `botLines` line; a game message |
| `end` | Camera back, controls back, the fight starts |

Everyone is locked during it (cutscene_status, minimap off, npc ops hidden, untargetable), as `QuestScenes`
does for quest cutscenes. Each phase can also play a short cut from `cuts.<name>` (no lock).

## Phases

Zuk's hitpoints are 1200 plus 500 for each fighter after the first (bots count). Phases start at a
fraction of his maximum (`phases[].from`):

1. **The Prison Breaks** (100%): his blast every 10 ticks (behind the glyph, or take up to 148), magma bombs.
2. **Fire of the Ancestors** (70%): a JalTok-Jad (two with 4+ fighters) and flame walls.
3. **The Healers Rise** (40%): four Jal-MejJak heal him until hit, then rain fire on the hitter;
   he attacks every 7 ticks, at two targets.
4. **Unchained** (15%): the glyph shatters; his blast hits everyone for up to 55; more bombs.

A Jal-Xil and Jal-Zek pair comes on a timer all fight, for the glyph first.

New attacks:
- **Magma bomb:** a fireball lobbed at where a fighter stands; it bursts on that tile and the ones round it (25-50).
- **Flame wall:** one half of the room lights up for 5 ticks, then burns (45-75). The middle column
  (`seamX`) is safe. His blast waits until it has burnt.

## The bots

`Bots.Zuk.js`, built on Nex's pattern and cut down for one room: rangers (twisted bow) and magers
(sanguinesti staff) alternating. Each bot, every tick: brew and restore, pray against whatever is
targeting it (it reads a Jad's attack animation), dodge bombs and flame walls after its reaction time
(5% fumble), stand in its own slot behind the glyph, then do its job. Jobs are handed out to the team
once a tick: healers still on Zuk to the nearest free bot (magers first), each Jad to a ranger, the
Xil and Zek to whoever is left, everyone else on Zuk. Zuk is in `Bosses.BossBots` for the shared chat.

## Loot

`loot` in `zuk.json`: for each real player still standing when he dies, the `always` drops, one roll on
the weighted `table`, and a 1-in-`chance` roll for each of the `uniques` (Infernal cape 1/25, TzRek-Zuk
1/100 through the pet system). Given once they're out: into the inventory, or on the floor.

## Not built yet / to check in game

- The flash's clientscript arguments (948: colour and transparency from, colour and transparency to,
  cycles) are read from the quest fades; a coloured flash is untested.
- Her npc (17000) is installed by NexAod.plugin.js; if it's missing she doesn't appear (server log says so).
- `zuk:story-unlocked` is saved but doesn't gate `::zuk` yet.

- Zuk now sleeps in his prison from the start of the scene; if he or the Angel fails to spawn, the owner gets a red `[zuk]` message.
- Graphic ids for the bomb impact (157) and flame-wall warning (1460) are placeholders.
- Jads in this fight have no healers.
- Only the owner and their bots fight; other real players can't join yet.
