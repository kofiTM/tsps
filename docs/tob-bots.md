# Theatre of Blood bots (server custom)

Research and plan for bot teammates in the Theatre of Blood. The bots, their memory and chat are the
shared boss bots (`docs/boss-bots.md`); the raid itself is `docs/theatre-of-blood.md`. Sources: the OSRS Wiki
(The Maiden of Sugadinti, Theatre of Blood/Strategies, Nylocas Matomenos, Blood spawn, Theatre of Blood),
checked against `server/plugins/minigames/tob/`.

## Roles

From the Wiki's strategy guide. Each bot gets one role for the whole raid; the role sets its gear,
spellbook and job at every boss.

| Team | Roles, in orb order |
| --- | --- |
| Duo | Mage, Ranger |
| Trio | Mage, Ranger, Melee (one freezer) |
| 4-scale | Mage (south freezer), Melee freezer (north freezer), Ranger, Melee DPS |
| 5-scale | Mage x2 (north and south freezers), Ranger, Melee x2 |

Orb order matters: at equal distance the Maiden targets whoever is higher in it, so freezers lead and a
teammate steps in front when they are low.

| Role | Spellbook | Job |
| --- | --- | --- |
| Melee DPS (mdps) | Arceuus (thralls) | Hammer the Maiden at once, then Scythe; kill stray Matomenos. |
| Melee freezer (mfrz) | Ancients | Freezes the north Matomenos (N1 on the first tick, then N2, N3, the 4s); melee/Scythe otherwise. |
| Ranger (rdps) | Lunar (Vengeance, Boost Potion Share) | Hammer at once, then Twisted bow; chinchompas on the frozen clump; shares a stamina before the Nylocas. |
| Mage / south freezer | Ancients | Freezes the south (S1, then S2 in the clump); ranges the Maiden from a distance between freezes. |

## The Maiden of Sugadinti

### Mechanics (Wiki)
- 3,500 hitpoints for 5 players; 87.5% for 4, 75% for 3 or fewer. Defence 200, Magic 350, 6x6, attacks every 10 ticks, magic only.
- **Blackstorm** ("tornado"): at the closest player, ties by orb order. Always lands, over-hits (no tick-eating), up to 36.5 + 3.5 x the Matomenos that reached her. Protect from Magic halves it. 50%: drains (damage + 1) / 5 off the stats behind the target's highest attack bonus.
- **Blood**: a splat on every player and two more in the 5x5 round the furthest one. Standing on one: 10 + 2 x those Matomenos a tick, healing her as much and draining prayer. No blood for her next two attacks.
- **Blood spawns**: 10% from a splat, 20% if it was stood on (halved when everyone dodges), at most eight, 120 hitpoints (scaled). They wander, leaving trails that hurt for 5-13 and heal her; trails last 20-30 seconds.
- **Matomenos**: at 70%, 50% and 30%, two per player (at most ten) from ten spots on the north and south walls, random below five players. 100 hitpoints (scaled). Each that reaches her heals her twice its hitpoints and raises Blackstorm. Ice spells freeze them; the freeze chance rises with effective magic attack, sure at +140.

### Checked against the game (`Maiden.TheatreOfBlood.js`)
| Mechanic | State |
| --- | --- |
| Hitpoints and team-size scaling, attack speed, Blackstorm damage, prayer, drain, targeting | Matches |
| Blood splats, their damage, heal, prayer drain and cooldown | Matches |
| The two extra splats | **Fixed:** went round a random player; now the furthest (Wiki) |
| Blood spawn hitpoints | **Fixed:** had 7 (the Entry-mode number in the generated monster data, unscaled); now 120, scaled |
| Matomenos count, spawn spots, walk, heal, frozen stop | Matches |
| Freeze chance (sure at +140 magic attack) | Not modelled: the game's normal Ice Barrage rule (freezes when it hits) |
| Blood 1 time in 4, splat life, trail life | Estimates (no source gives them) |
| Hard and Entry mode | Not built (Normal only) |

Untested in game: the raid's own test (`tests/theatre-of-blood.test.cjs`) needs a built server (`dist/`).

### What the bots must do
- **Before:** drop to two free slots (the salve and a food) for switches; prayers on (Protect from Magic for whoever she targets, offensive prayer).
- **Specials:** hammers first, then Bandos godswords a tick after (the order per team size is in the Wiki's guide); bring her Defence under 10, then plain attacks.
- **Freezers:** stand further away so Blackstorm targets someone else; freeze on the spawn tick in the set order; Ice Barrage the clump till it's dead or nearly.
- **DPS:** step off splats before her next attack; kill strays before going back to her; chinchompas on the clump (ranger).
- **Prayer and supplies:** restore when Blackstorm drains, brew down after splats; Protect from Magic for the nearest.

## Gear (`BotKits.TheatreOfBlood.js`)

Best in slot by role from the Wiki, every item one the game has. Each kit fills at most 27 of 28 slots.

| Role | Worn | Inventory |
| --- | --- | --- |
| Melee DPS (the tank) | Torva, Infernal max cape, Amulet of rancour, Scythe of Vitur, Ferocious gloves, Avernic treads (max), Lightbearer, dragon arrows in the ammo slot | Max mage switch (Ancestral, Tumeken's shadow, imbued god cape, occult), max range switch (Masori (f), Twisted bow, Dizana's max cape, Necklace of anguish), Bandos godsword, Dragon claws, Dragon dagger (p++), Salve amulet (ei), Book of the dead, rune pouch, 5 brews, 4 restores, 1 divine super combat (all 28 slots) |
| Melee freezer / Mage (both freezers) | Void mage helm, elite void, imbued god cape, occult, Kodai wand, Elidinis' ward (f), void gloves, Avernic treads (max), Magus ring, dragon arrows in the ammo slot | Ranged switch (void ranger helm, Dizana's max cape, Twisted bow, Ascension crossbows), Tumeken's shadow, melee switch (void melee helm, abyssal tentacle, avernic defender), imbued heart, Bandos godsword, the shared supplies |
| Ranger | Void ranger helm, elite void, Dizana's max cape, Necklace of rupture, Twisted bow and dragon arrows, void gloves, Avernic treads (max), Venator ring | Ascension crossbows, black chinchompas, Twisted buckler, Tumeken's shadow and void mage helm, melee switch (void melee helm, abyssal tentacle, avernic defender), Dragon warhammer, the shared supplies, 1 divine ranging |

Shared supplies: Dragon dagger (p++) (Verzik's Nylocas Athanatos must be poisoned), Salve amulet (ei)
(dropped after the Bloat), rune pouch, 7 Saradomin brews, 6 super restores, a stamina potion. Supply
chests after the Bloat and Sotetseg restock brews and restores. The crossbows' diamond ascension bolts (e)
sit in Dizana's quiver, so the worn ammo slot keeps dragon arrows for the Twisted bow.

## Rules for every boss (kofi)

These carry into every room of the raid, not just the Maiden:

- **The melee DPS is the tank.** Whatever a room needs tanked, the mdps does it. It has max melee, mage and range
  sets; the Lightbearer (special energy back twice as fast), Ferocious gloves and Avernic treads (max) stay on for
  every style. It has no Dragon warhammer: it specs the Bandos godsword (and Dragon claws).
- **Specials hold all fight.** Warhammer (-30% Defence on a hit) and godsword (drains its damage) take the Maiden
  from 200 to 0 Defence in about 15 ticks; it then climbs back 1 a minute, as in OSRS (about 2 by the kill).
- **The void bots use all three styles.** Void counts the style of the helm worn, so each switch puts on
  its helm: magic = void mage helm (Kodai and ward to freeze, Tumeken's shadow for magic that isn't a
  freeze), ranged = void ranger helm and Dizana's max cape (Twisted bow, or crossbows on a single small
  target), melee = void melee helm, abyssal tentacle, avernic defender.
- **Prayer follows the weapon in hand.** Magic weapon = Augury, ranged = Rigour, anything else = Zeal (Piety
  for bots without it). Switching weapon switches prayer.
- **Never cast in the wrong gear.** A freezer checks it is fully in its mage gear before every cast, and
  swaps first if not.
- **Two freezers a side at the Maiden (kofi).** The melee tank (Ancestral, Kodai, Augury) helps the north freezer
  and the ranger (void mage helm, Kodai) the south one: each freezes crabs onto its side's stack, then the tank
  scythes and the ranger chins it. Everyone on Ancients (the ranger's Lunar was never used). First test: 1 absorbed
  in three waves (was about 5).
- **The tank keeps the Scythe, not the Obligator.** With the Obligator's Smash fixed (no passive, as the Wiki
  implies), the scythe deals more at every ToB boss; Sotetseg is about even.
- **The tank wears the Amulet of blood fury** (30,000 charges): 1 melee hit in 5 heals 30% of its damage; checked
  in a fight.
- **Splash only on a stack.** Barrage and chinchompas go on two or more targets that one splash reaches;
  a lone target gets a single-target weapon (crossbows on rapid).
- **Specials, then back to the spot.** After a Dragon warhammer or Bandos godsword spec, each bot goes
  straight to its own standing spot.
- Shared bot framework (roster, memory, chat, drop log) as in `server/docs/boss-bots.md`.

## How the Maiden is played now (2026-11-02)

- **Stacking (STACK_TILES).** Watched tick by tick: every north crab but N1 ends on one diagonal through
  3170,4448, every south crab but S1 through 3170,4444 - two tiles before she's reached. Each caster times
  its barrage (cooldown + the spell's flight + 1 tick for an NPC) to land as the crab steps onto that tile
  (or the tile before/after: STACK_WINDOW), and holds its next cast for a crab due within 5 ticks. N1/S1
  are frozen at once (Wiki). The north and south freezers keep to their own side; the ranger takes
  whatever's left on either; the tank only re-freezes a crab whose freeze ran out and is walking at her.
  Result: 0-2 absorbed per kill (was ~5), stacks of 3.
- **Killing.** Frozen crabs only. The tank scythes the north stack, the ranger chins either side's stack
  (crossbows for a lone crab), the freezers crossbow their N1/S1 then barrage. The crab thawing soonest
  goes first (THAW_SOON): a thawed crab can't be refrozen for 5 ticks and is 2 steps from her.
- **Engine fixes found on the way (all players):** Ancient spells' effects (freeze, heal) now land with
  the hit, not at the cast; barrage splash finds NPCs for bots (it used the empty local list); a spell's
  attack speed is its own (5), not the staff's; the Maiden's +140 freeze roll happens as the hit lands.
- **Barrier.** A 2-tick walk through (forced movement), not a teleport. Bots follow 1-6 ticks apart.
- **After the kill.** Post-fight chat where they stand, then out through the barrier a few ticks apart
  and on to wait in the passage corridor (3175-3178, 4423-4428) like on the stairs. Once all are out
  the talk goes back to pre-fight topics, a conversation in progress always finishing first.
- **King of TOB** (`King.TheatreOfBlood.js`): ToB's own bot, the tank whenever he isn't in another
  party's raid (then a roster bot takes the slot), never at another boss (not on the roster). Silver
  player-moderator crown (chat icon 0, no rights), his own personality ("king") in the shared chat
  tables, his own drop log under his name.
  - He knows the theatre: ToB topics room by room (Wiki mechanics, purples, lore, modes) beside his life ones,
    joins only about 40% of the others' conversations as a listener, and ends about 30% of conversations
    with a theatre joke (`King.ENDERS`).
  - In the fights he is the only one talking (`King.CALLS`, Team.call/speakCalls/callouts): at the Maiden the
    start, the specs, each crab wave, all frozen, a late freeze (the bot named, or to himself), a crab
    reaching her (the side's freezer named), a wave cleared, blood spawns, her last 20%, the kill, and small
    talk every 18-32 ticks. Tables for the Bloat, Nylocas, Sotetseg, Xarpus and Verzik are written, ready
    for when those rooms get bots.
  - Each boss has its own table (King's MAIDEN_CALLS, BLOAT_CALLS, ...) and its own watcher in Team
    (maidenCallouts, bloatCallouts). At the Bloat (Wiki mechanics): the start, each down (counted), leave
    before the stomp (or stay in under 3%), who the stomp caught or a clean one, Defence back, waking,
    turning round, a bot in its sight (flies) or stunned by a hand (named), hands below 90%, running
    60-40%, switching below 40%, its last 20%, the kill, small talk while it walks. The after-kill chat
    waits for his calls, so his kill line comes first.

## On to the next room (2026-11-02)
- When their owner goes through the Formidable passage (Raid.advance builds the next room), the same
  bots, in pre-fight mode, follow: each waits in the corridor 2-14 ticks (`PASSAGE_DELAY`), runs to the
  passage (3176-3177, 4423) and goes through it as a player does (`Raid.follow`); stuck or still in her
  room 20 ticks on, it goes through from where it is. (`Team.nextRoom`, `TobBot.toNextRoom`.)
- In the new room each stands at the entrance 1-5 ticks (`ARRIVE_LINGER`), then waits before the room's
  barrier on its own tile, as on the Maiden's stairs (`BARRIER_WAIT`; the Bloat: x 3305-3309, y 4446-4449,
  the corridor in from the entrance at 3322, 4448). Pre-fight chat goes on, worded for the room's boss
  (`CHAT_BOSS.BLOAT` = "bloat", in `Bosses.BossBots`).
- Tested: Maiden killed (`::tobcomplete`), owner through the passage - the four arrived 4 s apart and
  spread out before the Bloat barrier. The Bloat fight itself has no bot jobs yet.
- The Bloat: they wait right at its barrier (x 3305-3306, y 4446-4449) and go through 1-2 ticks after their
  owner (`BARRIER.BLOAT.follow`; the Maiden keeps `FOLLOW_DELAY` 1-6).
- `::tobroom <room>` moves only the players; a bot team follows on its own as through the passage
  (`player.__tobTeamBot`).

## The Bloat checked against the Wiki and cache (2026-11-02)
Fixed in `Bloat.TheatreOfBlood.js`, tested with a logged run (infinite hp, Bloat set to 55%):
- Line of sight is its own (Mod Ash): any tile on its 5x5's side nearest the player with a clear view
  (`bloatSees`); used for the flies and the stomp (round a tank corner, out of sight, it misses).
- Flies hit 10-20 a tick (was 1-20); they spread to every player a bitten one can see (was only those beside).
- It no longer plays seq 8083 on itself - that is the flies graphic's (1568) animation. Its own: 8080 stand,
  8081 walk, 8082 asleep (33 ticks, stomp sounds at 29.6-29.9).
- A hit while it's down now counts (the flag was never set, so every walk got the unhit +4).
- Below 40% every attack switches walk/run, also while down; a change of speed, like a turn, keeps it up 5 ticks.
- Hands land 5 ticks after their shadow (the flesh graphic's fall, seq 8088, is 5.6 ticks; it was 3), and a
  volley already falling still lands when it shuts down.
- Checked right as it was: 32-tick shutdown with the stomp (40-80) on tick 30, Defence restored; walks 34-42
  (+4 unhit, 38-46 first); 32-tick turn cooldown; runs 40-60%; damage halved while walking; hp scale by
  team size (Shared.MODES). Measured: walks 41 then 42 (unhit), 37/40/35/35 (hit), shutdowns 32.
- Still estimates (no source gives them): the hands' count (16), spacing (5 ticks), area and stun (5 ticks);
  the turn chance once off cooldown.

## Between rooms (kofi, 2026-11-02)

- **Leaving a room** (`EXITS` in Bots, one entry per room; the Maiden keeps its own `afterFight`): after the kill they
  chat where they stand a few seconds, walk out through the room's exit barrier a few ticks apart, stop at its
  supply chest if it has one (the Bloat's at 3269,4449 - tiles may be shared there), then wait spread out before
  the passage on (the Bloat: corridor 3271-3276, 4446-4449; passage 3269,4447-4448). Talk turns to pre-fight once
  all are out.
- **Into the next room**: they follow their owner through the passage a tick or two apart, are re-kitted (gear and
  supplies full) as they arrive, and wait spread out before its barrier (`BARRIER_WAIT`: the Nylocas 3292-3299,
  4256-4259, its barrier at 3295-3296, 4255).
- **Into the Bloat's fight**: each waits at the barrier until the Bloat can't see it for a few ticks of its walk,
  then goes in a tick or two apart.

## Next bosses
The Pestilent Bloat, the Nylocas, Sotetseg, Xarpus and Verzik get the same treatment in turn: the Wiki's
mechanics checked against their room's unit, then each role's job there.

## Bots across instances (tested 2026-11-02)
5 ToB + 5 Nex instances at once: 40 team slots, 40 different bots, none online twice (Kit.freeName takes only a name nobody online has). King of TOB went into the first ToB instance; when it closed, the next one made (another player) got him back. Bots from a closed team are picked again at once.

## The Bloat fight (bots, 2026-11-02)
`TobBot.fightBloat` / `hideFromBloat` / `bloatAttackTile` (Bloat only; prayers, eating and gear go back to the usual each room):
- Gear (`BLOAT_GEAR`): everyone melees it with the Salve amulet (ei) - the tank Torva + scythe, the void bots
  the void melee helm, abyssal tentacle and avernic defender. Protect from Missiles for the flies.
- While it moves: out of its sight on the far side of the tank. The hiding tile is checked against where
  it will be for the next 5 ticks, following it round its corners (`BLOAT_LOOKAHEAD`), off its path and off
  falling hands' shadows (`room.fallingHands`). Walking while it walks (kofi), running while it runs, and
  running to get to safety (in its sight or about to be) or off a shadow.
- When it shuts down: in on it 0-2 ticks after (each its own moment), one special a down while there's
  energy (godsword for the tank and freezers, hammer for the ranger), from its own tile beside it (sometimes
  a teammate's - 30%), and out of its sight from tick 20-22 of the down, before the stomp on tick 30
  (staying in below 3%, Wiki).
- Eats at 70% here (`BLOAT_EAT_AT`); one extended stamina potion (kit) when run energy is low.
- Each room: a fresh bag and its starting gear as it arrives (kofi).
- After the kill: prayers off, the King's kill call, post-fight chat; they follow when the owner goes on.
- Also fixed: the Bloat's turnaround went to the corner after next (cutting across the ring into the tank) -
  it now walks back to the corner it last passed. The extended stamina potion is drinkable (40% run energy,
  4 minutes of stamina, Wiki). Maiden blood spawns stay west of her barrier (one wandered out and the ranger
  chased it through).
- Tested (9 fights; the last): 3:29 kill, no deaths, seen 3 times in 682 ticks of it moving, all 16 stomps
  missed, 2 hand hits.

## Maiden stacks and splashes (2026-11-02, later)
- Barrage and chinchompa splashes follow the Wiki ("Enemies larger than 1 tile"): a 3x3 round the target's
  true tile, and a 2x2 crab is caught if any of its tiles is inside (CombatFactory.canAttackSecondaryTarget,
  `footprint` flag, used by MagicCombatMethod and Chinchompas.plugin). Other area attacks keep their rule.
- The chinchompa explosion graphic shows on the target only; splash hits just take damage.
- Bots aim at the crab whose 3x3 catches most (the north-east one of a pile); the plan sends one caster per
  3x3 of walking crabs and marks every crab it will catch.
- Freeze timing follows each crab's real walk (straight, then diagonally into her front): every north crab
  crosses (3170,4448) and every south one (3170,4444) (`Team.stackPoint`). Tested: 1 absorbed, 227 ticks,
  stacks of 3-4 caught by one hit.
- Crabs that reach her step two tiles into her body before the absorb animation (8097).
- Bloat: bots pick attack and hiding tiles by real walking distance (`TobBot.bloatSteps`).

## The Nylocas checked against the Wiki (2026-11-02)
Sources: Wiki (Nylocas Vasilias, Theatre of Blood/Strategies, Strategies/Nylocas), Blert (Nylocas mechanics).
Tested on the test server tick by tick (probe log, since removed).
- **Waves:** the 31 fixed waves (`NylocasWaves`), a spawn check every 4 ticks (a cycle), wave 1 on the 2nd
  cycle. The cap is 12 alive for waves 1-19 and 24 from wave 20, counted spawn to despawn. A capped wave waits
  for the next cycle. Tested: waves at ticks 8/12/16/20.
- **Crabs:** small/big hitpoints 11/22 (5 players), 9/19 (4), 8/16 (3). Bigs split into 2 smalls of random
  styles, which never aggro. Every crab explodes 52 ticks after it spawns (tested). Wrong-style hits do nothing.
- **Flickers** (wave 16 on): switch style once past their lane's halfway point, hold 2 ticks, then take their
  final style. Tested: each crab switched at age 4-5 and settled 2 ticks later.
- **Pillars:** when one falls, its attackers turn on the players; all 4 down wipes the team.
- **Vasilias:** lands in the middle (3294,4247) at the start of the 5th cycle after the last crab is gone, in
  melee form. Tested: arrived 5 cycles after. Changes form every 10 ticks to one of the other two styles
  (tested). Attacks twice a form (tested, after a fix: it was 3), never on the tick of a change, each attack
  at one random player. Max hit 70: melee fully blocked by Protect from Melee, mage/range hit about 17 through it.
  A wrong-style hit is reflected at the attacker and heals him. 50 Defence.
- **Fixed:** the engine's NPC "retreat" stopped Vasilias 4 tiles from where he landed, and he dropped his
  target and never attacked. Vasilias and every nylocas now chase without retreating.

## Nylocas plan for the bots (built 2026-11-02)
kofi's team: the King (mdps, tank) + the 3 void bots (mage, mfrz, rdps) + kofi, wherever he likes.

### Who takes what (Wiki's 4-man: 1 mage, 2 melee, 1 ranger)
| Bot | Waves | Gear for the waves |
| --- | --- | --- |
| King of TOB (mdps) | East lane + melee crabs anywhere near the middle | Torva + Scythe (3 crabs in a line), Piety |
| mfrz (2nd melee) | South lane melee crabs, west if free | Void melee helm + abyssal tentacle + avernic defender, Zeal |
| rdps (ranger) | Every ranged crab; clumps of 2+ | Void ranger + Ascension crossbows (rapid) on singles, Black chinchompas on 2+, Twisted bow on bigs, Rigour |
| mage | Every magic crab; clumps of 2+ | Void mage + Tumeken's shadow on singles, Ice barrage (Kodai) on 2+, Augury |

### Kill order (every bot, every tick)
1. Aggressive crabs (`!` in the table) attacking a player: the nearest bot with that style.
2. Crabs on a pillar: the pillar under most attackers first; a pillar must never fall.
3. Bigs before they reach the pillar (a split makes 2 crabs of random style).
4. Lane crabs walking in, nearest the pillar first.
5. Splits (never aggro): cleaned up when nothing above is left.
- Flickers: wait until they take their final style (2 ticks after the switch), then treat as above.
- A crab of a style nobody near has: the King switches his whole set to it.
- Wrong-style hits do nothing, so a bot only attacks crabs of the style it has on.

### The 20 ticks between the last crab and Vasilias
Brew/restore up, everyone gathers round the middle where he lands, the whole melee set on (he lands
in melee form), Protect from Melee on.

### Vasilias (kofi: fight him where he lands, standing round him so he stays in the middle)
- **Prayer:** Protect from Melee all fight (melee blocked; mage/range only ~17).
- **Each form, everyone swaps their WHOLE set before the first hit:**
  | Form | King of TOB | Void bots |
  | --- | --- | --- |
  | Melee (white) | Torva + Scythe, Piety | Void melee helm + tentacle + defender, Zeal |
  | Ranged (green) | Masori (f) + Twisted bow + Dizana's max cape + anguish, Rigour | Void ranger helm + Twisted bow/crossbows + Dizana's, Rigour |
  | Magic (blue) | Ancestral + Tumeken's shadow + imbued god cape + occult, Augury | Void mage helm + shadow + imbued god cape + occult, Augury |
- **Never hit in the old style after a change:** a hit still in flight when he changes is reflected and heals
  him, so no attack whose hit would land after the 10th tick of the form.
- **Specs:** the King's Bandos godsword in his first melee form (50 Defence), then Dragon claws.
- **Standing:** melee next to him; ranger and mage 3-5 tiles out, all round the same middle.

## The Nylocas fight as built (Bots.TheatreOfBlood.js, 2026-11-02)
- **In:** the bots wait north of the barrier (BARRIER_WAIT.NYLOCAS) and cross 1-3 ticks after their owner
  (BARRIER.NYLOCAS, a barrier across y 4255).
- **Waves (TobBot.fightNylos, Team.nyloPlan):**
  - One plan a tick. Kill order: crabs on the team, then crabs on a pillar (lowest pillar first), then
    bigs, then walking-in crabs (nearest a pillar first).
  - Each crab goes to the nearest free bot of its style, and bots keep their target. A crab nobody of its
    style is free for goes to the King in his whole set of that style. The 2nd melee swaps only for crabs
    on the team or a pillar.
  - Free bots double up on bigs only.
  - Crabs are hit down the lane 1-3 ticks after they spawn (kofi, NYLO_REACT). Flickers wait for their last
    style. A crab 49+ ticks old (about to explode) is left.
  - Spots (Wiki Roles): the King west, the 2nd melee east, the ranger and mage round the middle.
  - The whole set goes on before any hit (wearSet). Auto-retaliate is off in this room, so nothing is hit
    in the wrong style.
  - Overhead prayer: protect from whatever is attacking that bot, else Protect from Magic.
- **Weapons:**
  - King: the Obligator on Smash (3 ticks, kofi) on small melee crabs, the scythe on bigs.
  - 2nd melee: void melee with the tentacle.
  - Ranger: crossbows, chins on a clump of 2+.
  - Mage (kofi, 2026-11-03): Ice Barrage with the Kodai and ward only when its 3x3 catches 2+ magic crabs; the
    mage and ranger first take the crab whose splash catches most of their style. A lone magic crab gets
    Tumeken's shadow. The ranger: chins on 2+, the crossbows on singles. Tested: 32 barrages (74 crabs hit),
    36 chin throws (116 hit); about half the barrages caught one crab because the rest moved or died while
    the spell flew. That run ended the waves with 1 pillar standing (2 the run before, when the mage
    barraged every crab).
- **Between the waves and Vasilias:** brew up, melee set on, Protect from Melee, round the middle.
- **Vasilias (fightVasilias):**
  - Protect from Melee. Each form (room.formChanges), every bot swaps its whole set 0-2 ticks in.
  - A hit is held if it would land within a tick of his next change. Projectiles count a tick more than the
    Wiki formula; tested, hits right on the edge landed on the change tick and healed him.
  - The King opens with a Bandos godsword spec in a melee form, then claws.
- **Tested (4 bots alone, owner standing still):** all 31 waves with 2 pillars standing (188 killed, 14
  exploded), then Vasilias dead about 150 ticks after he landed. No deaths, no wrong-style hits from the bots.
- **After the kill (2026-11-03):** each bot runs back north through the Nylocas barrier at its own x (EXITS.NYLOCAS,
  a barrier across y 4255), waits in the hallway by the passage (3303, 4275-4276, beside the room's entrance,
  kofi), and follows its owner through it 2-14 ticks apart. In Sotetseg's room they wait south of his barrier
  (BARRIER_WAIT.SOTETSEG; barrier 3278-3281, y 4307, cache) and cross 1-3 ticks after their owner
  (BARRIER.SOTETSEG). Tested: all 4 out, through, at his barrier and in after the owner. His fight isn't built:
  inside they stand where they crossed.
- **Not done yet:**
  - Pillar hitpoints are an estimate (500 each, hit for 0-max every 3 ticks). A 2018 patch note gives 130 for
    5 players, but nothing says how much a crab hit does to a pillar.

## Bloat entry fix (2026-11-03)
- kofi saw 2 bots go in and 2 wait. All 4 had waited for the Bloat to be round the far side. Then each took its
  0-2 tick stagger (ENTRY_STAGGER) and looked again; the 2 on longer staggers saw it turning back and waited
  another whole lap (about 20 s).
- Now a bot that has seen the barrier clear goes after its stagger without looking again (entryCommitted). The
  clear check already looks ENTRY_LOOKAHEAD (6) ticks ahead, past the stagger.
- Tested: all 4 waited, then went in within 2 seconds of each other.

## Sotetseg checked against the Wiki (2026-11-03)
Sources: Wiki (Sotetseg; Theatre of Blood/Strategies, Sotetseg), osrsbestinslot (Sotetseg).
- **Matches:**
  - 4000 hitpoints (normal mode), attacks every 5 ticks.
  - Melee up to 45 (22 through Protect from Melee), landing a tick late.
  - Balls up to 50, blocked by the right prayer; a miss turns protection prayers off for 3 seconds. The ball
    splits into a red (magic) and a grey (ranged) one at others.
  - After 10 balls, the big ball (up to 188, shared within a 3x3).
  - Mazes at 66.6% and 33.3%; wrong tiles hit for 6.67% of hitpoints + 15; 1-3 every 7 ticks in the realm.
  - Defence comes back after each maze (minimum 100).
- **Fixed:**
  - The red vortex now damages the whole party when it catches anyone (Wiki), once, and is gone. It used to
    hit only the one caught; the once-and-gone part is an estimate.
  - Stepping back to the third row calls the vortex off (Strategies).
  - The maze floor's wrong tiles hurt only after the team has been pulled (they hit everyone standing in the
    arena as it began).
  - The room records each ball in flight (incoming) and the big ball (bigBallOn), for the bots.
- **Estimates kept:** the half-and-half melee choice beside him, the maze generator, the vortex's 35-45,
  where the portal and pull tiles are.

## The Sotetseg fight as built (TobBot.fightSotetseg, 2026-11-03)
- **Gear:**
  - Wiki defences: melee +30, ranged +120, magic +10. The void bots in void mage + Tumeken's shadow (Augury),
    spread to their spots (SOTE_SPOTS, 6-7 tiles out; Wiki: spread out for more time on the orbs).
  - The King beside him in Torva + scythe (the Wiki's first melee weapon).
- **Prayer:** for the next ball coming at it - Protect from Magic for red, Missiles for grey.
- **Specials (Wiki roles 1-2/1-3/2-3):** the King's godsword every phase, the ranger's hammer at the start and
  after maze 1, the 2nd melee's godsword after mazes 1 and 2, the mage's at the start and after maze 2.
- **Big ball:** everyone runs within a tile of its target and stays there till it lands.
- **Maze:**
  - A bot runner walks the red path tile by tile (addSteps, never across), waits 4-6 ticks on the third row
    (Wiki), runs to the end, steps off the top to the portal and goes through.
  - Everyone else follows the runner's glow tile by tile, never past it.
- **Tested:** killed in about 370 ticks; both mazes cleared (runners the King and the mage), no wrong tiles,
  no vortex hits, 109 balls blocked, big balls shared 3-4 ways, no deaths.
- **After the kill (2026-11-03):**
  - Out south through his barrier (EXITS.SOTETSEG), each to his supply chest (3281, 4293) for a moment, then
    waiting by the passage (3279-3280, 4293, beside the entrance).
  - Through it 2-14 ticks after their owner, up to just south of Xarpus' barrier (3169-3171, y 4379, floor 1;
    cache), and in 1-3 ticks after their owner (BARRIER.XARPUS).
  - Tested end to end, no errors.
- **Not done yet:** the Xarpus fight (inside they stand where they crossed).

## Fixes after kofi's raid (2026-11-03)
- **Chat:** no drop or loot talk in the Theatre until its chest (Chatter.conversation `noLoot`, set by the ToB
  bots for every room but REWARDS); Nex and the other bosses are unchanged. Tested: 0 of 3000 sample
  conversations.
- **Sotetseg's big ball:**
  - The King no longer runs between the stack and Sotetseg. Out of scythe reach in the stack, he wears his
    whole mage set and shadows Sotetseg until the ball lands, then goes back to melee.
  - Everyone else holds the stack too, hitting from it only within their reach.
- **After a kill:** a room's NPCs' queued hits are dropped when the room completes (HitQueue.cancelFrom,
  called from Room.complete), and Sotetseg's balls in flight do nothing once he's dead. kofi saw the King
  hit twice walking out.
- **King lines:** "the maze is coming" (said after both mazes) became "eyes on the orbs", and his kill line
  "the maze is mine" became "the maze is beaten". His Xarpus lines no longer call the exhumed "pools".

## Xarpus checked against the Wiki (2026-11-03)
Sources: Wiki (Xarpus; Theatre of Blood/Strategies, Xarpus).
- **Matches:** 5000 hitpoints, starting at 75%; exhumed heal him unless stood on; spit every 4 ticks with a
  3x3 splat; pools 4-8 a tick for the rest of the fight; up to 9 a tick under him; the screech at 25%,
  staring at a quadrant and turning every 8 ticks, never the same one twice running; 50-75 back per hitsplat
  from the stared quadrant.
- **Fixed:** 15 exhumed for 5 players (was an estimated 18; Strategies: "After 15 exhumed (12 in trio)"),
  and spits in orb order (Strategies), not at random. The room now keeps his last stare (lastStared).
- **Not done:** the exhumed he absorbs don't raise his poison or stats (the Wiki gives no amounts).

## The Xarpus fight as built (TobBot.fightXarpus, 2026-11-03)
- **Exhumed phase:** each risen exhumed goes to the nearest free bot (Team.exhumedPlan), who stands on it;
  otherwise they wait round the middle.
- **Gear:** the King beside him in Torva + scythe. The void bots in elite void ranged + Twisted bow (Strategies;
  his magic is 220) on their back-row spots, spread out.
- **Specials:** the ranger's 2 hammers first, then the godswords (Strategies).
- **Acid:** off a pool or from under him at once, to the nearest safe tile.
- **Screech:** in the stared quadrant they stop and move to where he last looked (the King to a tile beside
  him there). No hit is thrown if it would land as he turns.
- **Tested:** exhumed phase healed him only 78; Xarpus dead in about 340 ticks; no reflected hits (they moved
  quadrant 16 times); no deaths.
  - The bots still step on a lot of acid (332 bot-ticks over the fight) because their walking routes cross
    pools. They stayed above 60 HP, but it's one to improve.

## Xarpus acid tactics and on to Verzik (2026-11-03)
Sources: Wiki (Theatre of Blood/Strategies, Xarpus), bilsservices Xarpus guide.
- **Acid:**
  - The King steps back a tile, to 2 from Xarpus, the tick before a spit aimed at him (he spits in orb order,
    every 4 ticks), so the pool lands off his side. He stays out till that spit has gone, then goes back in
    (Strategies: the melee steps back so "no poison will splatter next to the boss").
  - The bows keep to the back two rows (Strategies), so their spits land on the edges. Off a pool they move
    about 2 tiles along those rows (guide: two tiles from each impact - more spreads more acid).
  - Every move in his arena is a route over clean floor that never crosses a pool or goes under him
    (TobBot.walkClean; Wiki: skipping over a poisoned tile still hits).
  - Tested: he died faster (343 hitpoints left at tick 240, against 1409 before), with less acid stood on
    (181 bot-ticks by then, against 219). No reflected hits, no deaths.
- **Xarpus exit:** out north through his far barrier (3169-3171, y 4395, floor 1; EXITS.XARPUS), a wait by his
  door (3169, 4400; waitIn now takes a box's own floor), through it after the owner.
- **Verzik:** no barrier - they wait a few tiles south of her throne (BARRIER_WAIT.VERZIK, 3162-3174, 4313-4317),
  walking about in pre-fight talk, and join her fight when the owner starts it (Verzik.onStart). Her fight
  isn't built. Tested end to end.
- **Chat:** sotetseg, xarpus and verzik added to Bosses.BossBots, so "{boss}" lines name them.

## More fixes from kofi's raid (2026-11-03)
- **Vasilias:** the protection prayer follows his form (Missiles for ranged, Magic for magic, Melee for melee;
  they had kept Protect from Melee). Tested: 36 of 36 of his attacks on the bots met the right prayer.
- **Xarpus' screech:**
  - Wiki: only whoever attacks from the quadrant he stares at is hit back (already so in the room).
  - The bots never attacked in it: counting the weapon's cooldown as flight time held every swing, and
    dropping the target each tick reset it. Now only the swing about to go out the tick before he turns is held.
  - The same slip in Vasilias' end-of-form hold is fixed too.
- **King at Xarpus (TobBot.kingSide):** the side beside him he can reach over clean floor, the shortest way and
  not in the stared quadrant (he had run through acid on three sides). With no clean side left, his whole
  ranged set and the bow from clean floor.
- **Tested:** each bot stood on acid about 10 ticks all fight (King 11, against 180+ between them before), the
  screech phase took him from 791 to 168 in 32 ticks, no reflected hits, no deaths.

## Verzik checked and the bot fight (2026-11-03)
Sources: Wiki (Verzik Vitur; Theatre of Blood/Strategies, Verzik).
- **Room fixes:**
  - Phases 2 and 3 have 3500 hitpoints each, scaled like phase 1 (they kept phase 1's 2000).
  - Her phase 3 ranged and magic hit up to 34.
  - The green ball goes to every player once (spent once it has; lands hard only with nobody near).
  - The Dawnbringer special works (only the old Entry raid allowed it) and hits 75-150 on her shield (its
    own roll gave 0-1).
  - Phase 3's ranged and magic hits judge prayer as they land (players switch to her animation; judged as
    she threw, nobody could block magic).
  - The room exposes ticksToBlast, landing (urn and purple tiles), p3Incoming, dots and greenOn.
  - `::tobphase` skips any room's boss to its next phase.
- **Bots (TobBot.fightVerzik):**
  - **Dawnbringer:** the King takes it from Xarpus' skeleton (3171, 4397, past his far barrier), dropping a
    brew for room. He keeps it through the restock and holds it at Verzik, specs twice, drops it, and the next
    bot in orb order picks it up (dropping a brew for room, picked up again after). Tested: 8 specs, 89-150 each.
  - **Phase 1:** melee; behind a pillar, 2-3 tiles off it and each its own tile, for each blast. Pillars the next
    blast could bring down are left. Tested: no damage.
  - **Phase 1 to 2:** with her shield nearly down they go to the middle by where she lands (kofi; two tiles south
    of 3167, 4313), clear of the falling pillars (their rubble is 5x5).
  - **Phase 2:** bows either side of her, Protect from Missiles (Magic once she heals), off urn and purple tiles.
    Homing nylocas are shot from 3+ tiles, or outrun (melee ones always). The Athanatos is poisoned with the
    dagger, and the Matomenos killed first.
  - **Phase 3:** the King tanks with the scythe, the others bow from 2+ tiles out. Prayer by what she's
    throwing (tested: 64 of 64 right). One yellow each (tested: all safe). The green ball taken, or bounced
    below 80%. They run from their tornado, attack a web they're stuck in, and handle nylocas as in phase 2.
- **Still open (tested 2026-11-03, kofi's test cut short by tests stopping):** bots still die in phases 2-3:
  - nylocas explosions (63) catch some;
  - web bursts happen even though the bots attack the web - their hits may not land on the web NPC;
  - two phase 3 deaths had no logged cause.
  - A full natural kill hasn't been seen yet.

## Xarpus tweaks from kofi's raids (2026-11-03, later)
- **King's step back:** back onto the tile he stepped out of the moment the spit has gone out (one step; round
  acid if further). He'd waited on the step-back tile and the spit landed on him every time.
- **Off acid:** to the nearest clean tile reachable without crossing acid (Bots.nearestClean). He'd stepped onto
  tiles walled in by pools and walked over them.
- **Long detours:** if the clean way round to a tile beside Xarpus is more than 3 steps longer than straight
  there, the King walks straight through (kofi; KING_DETOUR).
- **Exhumed:** each seen 1-3 ticks after it comes up (kofi: they reacted too fast; EXHUMED_REACT). The owner
  takes the one he's nearest unless he's ::invis.
- **Tested:** King on acid 25 bot-ticks all fight, against 40 before - about the others' 20-23.

## The King at the Nylocas, and the potato (2026-11-03, later)
- **King's priority (kofi):** a group before a single, of whatever style has most crabs up. When a pillar drops
  under 200 (PILLAR_DANGER), the crabs on pillars or the team come first (groups of those first).
  - Tested without that rule: two pillars down by wave 22.
  - With it: all four up to wave 26, two left at the end, as the best run before.
- **King's weapons:**
  - Magic group: Ice Barrage from the Kodai in Ancestral (never the shadow on 2+).
  - Ranged group: chins in Masori.
  - Melee group: the scythe, from the tile beside the crab whose real swing (ScytheOfVitur.cleaveTargets: the
    tile faced and its two neighbours) catches most melee crabs (scytheSwing). He walks there first.
  - Singles: the Obligator on Smash (melee), the shadow (magic), and the Ascension crossbows on rapid (small
    ranged crab) or the bow (big).
- **King's Nylocas-only items:** chins (300) and the crossbows, with diamond Ascension bolts set in his Dizana
  quiver, given on arrival (a brew out for each slot). The next room's restock clears them.
- **Barrage timing:** cast the tick after the wand and ward go on (gearChangedAt). kofi saw the barrage, then
  the switch.
- **Chat:** two King questions that answered themselves were cut ("which would it be? i'd be all of them" -
  his teammate then handed it back and he answered again).
- **Rotten potato, Eat:** "Theatre of Blood..." first, with every Theatre command over two pages (enter, go to a
  boss..., skip phase, cross barrier / complete room, kill a bot, Ver Sinhaza). "Go to a boss..." lists Bloat,
  Nylocas, Sotetseg, Xarpus and Verzik.

## Small fixes (2026-11-03, later)
- **The King's swing tile** is only for getting in. Already beside the crab he's on, he swings from there.
  kofi: one swing killed the crab beside his target, the best tile moved, and he ran round and back.
- **Gear swaps wait for the attack timer** (attack delay over 1 and not yet in the set: no swap). kofi: the
  mage went to the shadow mid-barrage.
- **`::tobkillboss`** kills the room's boss at once, every phase skipped, with a real hit (Room.killBoss; Verzik
  goes through her death). At the Nylocas during the waves it clears them and completes the room.
- **`::tobphase` at the Nylocas** clears the waves and summons Vasilias at once.
- **Phase-skip kills** are real hits now (set to 0, a boss could be left standing).
- **Bots turn prayers off** on arriving in a room.
- **`::tobroom` from outside the theatre** enters with the bot team first.

## King's crossbows, his lines and the bar title (2026-11-03, later)
- **King's ranged at the Nylocas:** the Ascension crossbows on rapid for every lone ranged crab, big or small, and
  in Vasilias' ranged form - never the Twisted bow there (kofi: quicker onto the next target). Chins stay for groups.
- **King's lines (Nylocas only):** 20 "king of switching" lines, his first words after the barrier (call
  "switching", before "start"); 10 more kill lines (easy, not tired from the switches, definitely no AHK clicker).
- **Bar title:** the client redraws the npc's name ("null" for the pillars) after any value change, so BossHud
  sends a set name again the tick after every change (nameAgain). A bar shown without a name, or a new npc
  with none, drops the old one.
- **Bar title, the real cause:** the client's redraw (script 2103) writes the npc's name (varp 1683) over the
  title whenever there is an npc, and keeps the text sent only when varp 1683 is -1. The resend-next-tick
  attempt didn't help (kofi still saw "null"), so it's gone: a bar with its own title is sent with npcId -1
  (watcherHud), and its open scripts (2376, 2101) don't read 1683.
- **Tested:** the King's first line over the barrier was a "king of switching" one, then the start call; in
  Vasilias' ranged form he wielded the crossbows in Masori; his kill line was a new one; no deaths.

## Wipe while watching (2026-11-03, later)
- kofi, on ::invis, saw all four bots die at the Nylocas: the raid didn't end and he couldn't leave. A wipe needed
  every member jailed, and an invisible watcher never is (nor is he hit by the last pillar's collapse).
- Now the raid fails once everyone but invisible watchers is jailed (RaidState.wiped, at least one jailed); the
  watcher goes out with the party and keeps his items (no retrieval-chest store).
- `::tobkillbot` skips bots already in the jail (their hitpoints come back there, so it kept picking them).
- Tested: tester invisible, all four bots killed one by one - the raid failed and put the tester at Ver Sinhaza.
- **Invisible wipe = the room again (kofi):** with a watcher (::invis) and everyone else jailed, the room is rebuilt
  instead of failing (RaidState.retryRoom): the dead released and healed, the watcher back where he crossed the
  barrier (the entrance if he never crossed), the bots walking back to the barrier on their own (Team.nextRoom
  now also sees the same room built again; the Maiden's team goes back to "pre"). Tested: all four killed - "The
  Nylocas begins again", bots at the barrier, raid still open.

## Nylocas: groups kept (2026-11-03, later)
- kofi's lost run (all four pillars down near wave 20, the last one's collapse killed the bots): the plan was
  remade every tick and the mage, ranger and King jumped to whichever group was best that tick; each jump reset
  their attack, and the King walked to 23 swing tiles in 2 minutes.
- Now a bot keeps the group it's on while it is still a group of 2+ (Team.nyloLast); the King drops his for a
  pillar under 200.
- Tested (invisible owner): all 31 waves, Vasilias reached with 2 pillars (NW 144, NE 209) - as the best run before;
  45 barrages in the waves (mage 30, King 15; was about 32), King's swing-tile walks 18 all fight.
- Seen by kofi: crabs flicker and snap round when they change style - the npc sync re-adds an npc whose id
  changes (ClientProtocol); a real transform update is its own task.

## Xarpus: circles kept, step-back timing (2026-11-03, later)
- **Exhumed circles:** each bot keeps the exhumed it was given while it's up (Team.exhumedPlan keeps last tick's
  jobs; the owner standing on one takes it). kofi saw two bots close together swap circles: nearest-free was
  worked out fresh each tick. Tested: 15 exhumed, one bot each, start to end.
- **King's step-back:** two ticks before his spit, not one (kofi: he'd stopped dodging). A probe showed his step
  going the tick the spit was thrown, so it was aimed at his tile beside Xarpus and landed as he stepped back in;
  he then crept along the side, a pool a spit. Tested: three spits at him, each aimed at and landed on the
  step-back tile while he was back beside Xarpus.
- **King's barrier lines (kofi):** 20 more "start" lines per boss (King.*_CALLS.start), each spoken to the boss,
  funny or tryhard ("welcome to my theatre, maiden" style); all under 80 characters for chat. The Nylocas still
  opens with a "king of switching" line first.

## Verzik phase 1: pillars and the Dawnbringer (2026-11-03, later)
- **Which pillar takes a blast** (Verzik room): the first pillar on the line from the middle of her to the player
  (pillarOnLine). It was "out of her sight from her corner tile, then the nearest pillar within 4", so the gap between
  two pillars counted as hidden and a pillar behind the bots took the blasts (kofi: they were attacked to death once
  it fell). Every pillar sheltering someone takes the blast once (Wiki: several behind one damage it once), not only
  the one sheltering fewest.
- **Bots' pillar** (TobBot.pillarHide, Wiki Strategies): the pillars nearest her first, south-west before south-east
  ("hide behind the pillar directly south-west of Verzik, then move east once the right one collapses"), all on the
  tile right behind it (kofi), only a pillar over 60 (one blast's most) so they're gone before it falls.
- **Timing:** off to the pillar in time for the walk (running 2 tiles a tick, walking 1, three ticks spare), and out
  to her only with time to get back (kofi: an attack less if need be). An extended stamina sip below 30% run energy.
- **Dawnbringer special** (Dawnbringer.SpecialAttack): cast from 10 tiles like a powered staff, animation 1167 (the
  trident's and Sanguinesti staff's, kofi), cache spotanims 1546 cast / 1547 projectile / 1548 impact, hit landing
  with the projectile.
- **Dawnbringer hand-off:** dropped behind the pillar; the next bot stands beside it, waits a tick so it's seen on the
  floor, and reaches for it (seq 832, as OSRS from the next tile). The last bot drops it for the owner's specials.
- **Blood spawns** (kofi asked): they never step onto a player's tile, as in OSRS - osrs-docs Entity Collision: NPCs
  check the player flag unless on its fixed excluded list, and no Theatre NPC is on it. Unchanged.

## Xarpus: Wiki splatter, the King's dodge, bows outside-in (2026-11-03, later)
- **Splatter (Xarpus room):** Wiki Strategies - "The first player will splatter to the next player in sequence, while
  the remaining players will splatter to the next two players in sequence"; random tile only when stacked. Aimed at
  where they stand as it spits. It was 50% a random other player, else 1-2 random tiles.
- **King:** steps out for any spit that's his or splatters on to him (Wiki: "preemptively step back for 1 tick when
  Xarpus attacks with poison"); with no clean tile behind him he moves along Xarpus' side to one that has one.
  Tested (before that last part): 78 landings, 5 beside Xarpus, all splatters aimed at him with no clean step-back tile.
- **Bows outside-in (kofi):** their spots on the arena's outer edge (rdps 3170,4380, mage 3163,4387, mfrz 3177,4387);
  off acid to the outermost clean ring they can reach, the next tile along it, one ring in only when theirs is full
  (nearestClean's rank). Tested: 57 of 78 landings on the outer ring.
- **Corners and stepping back in (kofi):** melee tiles are a side of Xarpus, never diagonal to a corner (meleeTile);
  back in onto the tile he left only if clean, else a clean side tile one step away. Tested: 124 landings, none
  beside Xarpus, 92 on the outer ring, the King on acid twice all fight.
- **Dawnbringer checked:** specials cast from 5-7 tiles with the magic special (probe); the bots walk to her
  between specials to melee, as in phase 1.
- **Verzik phase 1 final test:** 52 blasts, every bot shielded, none hit, no pillar collapsed.
- **Phase 1 attacking again (kofi: they stopped attacking after the specials):** counting the trip both ways from
  beside her too kept them behind the pillar for good. Now: from behind the pillar, out once the blast has passed if
  there's time to get there, swing and get back; beside her, swinging (twice if there's time) till the walk back
  needs to start. Tested: melee hits on her every blast, no blast hits.
- **Last Dawnbringer:** dropped behind its pillar like the others; the bot says so in chat and the raid's host
  always gets a chatbox message with the tile, even when invisible (kofi).
- **Dawnbringer seen by all (kofi never saw any drop):** the engine shows an untradeable floor item to its dropper
  only. The bots now drop it as a static spawn (seen by everyone, no despawn, no respawn timer) - core API gained
  `ItemOnGround` and `ItemOnGroundState` (PluginManager/PluginTypes) for it.
- **Dawnbringer holder never walks up (kofi saw it run to her):** between its two specials the special was off for a
  tick and the bot kept attacking - a plain Dawnbringer attack walks up to her. It only attacks with the special on
  now. Tested: all 8 specials cast from 3-6 tiles.
- **No Dawnbringer at Verzik (kofi skipped Xarpus):** arriving with nobody in the party holding one, the King gets it,
  as if from Xarpus' skeleton. Tested straight to Verzik: 8 specials.
- **Every pillar checked:** for all six, the tiles 1-2 behind it (52 in all) - every one shielded by the blast rule.
- **Far pillars:** a pillar too far from her to walk out, swing and back between blasts - the bots shoot from the
  nearest tile by it that sees her (her shield caps them at 3 a hit), the walk back counted in the hiding.
- **Dawnbringer drop and pickup straight away:** dropped the moment the holder is back on its pillar tile, and picked
  up 1-3 ticks after (a person's reaction), both before the blast hiding (the dropped one lies behind the pillar).
- **Tested together:** 8 specials, 14 melee hits, 40 bow hits, 56 blasts with nobody hit; hand-offs 0-2 seconds.
- **Phase 1 hitpoints 1500 (kofi), scaled for team size like the Wiki's 2000 (Verzik P1_HITPOINTS).**
- **No more waiting in the middle:** at her last 150 they kept going to the middle and stood in the blasts while it
  took its time (kofi saw them die). Now they keep hiding and hitting, 3-5 tiles back from the pillar - clear of the
  rubble when every pillar falls as her shield breaks.
- **Each pillar to its last hit (kofi):** a pillar is kept till the blast that finishes it has gone out at it, then
  left at once - it falls about ten ticks later, with them behind the next one.
- **Far pillars, bows only:** the bow spot is searched as far as it takes to see her in range; none, they stay hidden
  (kofi saw them go in to melee from the bottom pillars).
- **Tested:** no blast hits while a pillar stood (96 shielded); at 1500 the six pillars (each used to the end) ran out
  before her shield broke - the bots deal about 1,150-1,250 in phase 1. kofi chose to keep 1500 for now.
- **With the owner fighting (kofi):** his own two Dawnbringer specials after the last bot's drop add about 150-300,
  so the team reaches roughly 1,300-1,550 - 1500 kept. (The bots-only test above had the owner watching invisibly.)
- **Bows sooner at far pillars:** the ranged set goes on while hiding behind a far pillar (kofi: the switch came late).
- **The King's Verzik talk by phase:** ambient1/2/3 in King.VERZIK_CALLS, each about its own phase (kofi: pillars in
  phase 2); none while she changes.
- **Right behind each pillar:** the hiding tile is on the pillar's back face (the side away from her; a tie, the
  face below it, as the Wiki's safespots), flat against it, at the end nearest her (kofi: they'd stood at the
  middle-left one's side, then at the far end).
- **The last Dawnbringer** goes behind a pillar that stands two more blasts, so the owner never picks it up from one
  about to fall (kofi).
- **Tested with the tester taking the last Dawnbringer and casting both specials (from 5 tiles):** her shield broke at
  blast t132 with four pillars standing; no bot hit by a blast.

## Verzik phase 1 spots from kofi, phase 2 melee (2026-11-03, evening)
- **kofi's pillar spots (PILLAR_SPOTS):** marked in game, two tiles under each pillar on the side nearest the middle
  (top-left 3163/3162,4317; top-right 3173/3174,4317; middle 4311 and bottom 4305 rows the same). The Dawnbringer's
  holder (or the King) on the first, where it's dropped; the rest split between the two. All twelve shielded.
  Tested: every bot on those tiles, no blast hits, hand-offs 1-2 seconds.
- **Her flight to phase 2:** a glide (npc.exactMove) from the throne to PHASE2_TILE during her 14-tick rise (8112),
  not a walk (kofi). The glide's cycles within the animation are estimates.
- **Phase 2 melee (kofi; Wiki Strategies "Scythe walking", guides: the 4-tick weapon's 1-tick step back):** all four
  melee her - King scythe, void bots tentacle - two on her west side, two on her east, one at each end of a side.
  One step out just before each of her beats (two ticks' warning), one step back in and at her as it's thrown; out
  of reach and still while she acts, walking on if further off; no sip on a step-out tick. While she lands they wait
  one tile out of her slam, straight out from their side tile.
  - Tested: from 8 slams and 3 hits on her to 0 slams, 0 urn hits and 48 hits in one run; later runs 2-5 slams
    (potions on the step-out tick - fixed - and a homing nylocas chase). The King's scythe timing is next.

## Verzik phases 2-3 against the Wiki, and the King tanking phase 3 (2026-11-03, evening)
Sources: Wiki (Verzik Vitur; Theatre of Blood/Strategies, phases 2, 2.5 and 3).
- **Room fixes:**
  - Body slam (beside her): up to 45 (was 50), thrown back 3 tiles (was 2), stunned 3 seconds (was 7 ticks). Under
    her: a stomp up to 82, "There's nothing for you there!" (was the slam).
  - Lightning bounces up to four times - the 4th takes 48+ (it chained through everyone).
  - Nylocas come back with a 25% chance after every third lightning, never while the Athanatos lives (was every fifth
    lightning, always).
  - Below 35%: her heal is a 3x3 AoE up to 45, Protect from Magic halving it, healing her half of each roll (was one
    player, up to 29, blocked outright).
  - Phase 3: she locks onto the nearest as she starts and switches only after 10 seconds out of her reach (P3.loseTarget,
    16 ticks; was random, never switching); ranged/magic up to 33, 34 once enraged; the green ball a set 75% of the
    Hitpoints level (was a roll up to 74%); a tornado back 16 ticks after a hit (was 15).
  - Her flight to phase 2 a glide (exactMove) during her 14-tick rise.
- **Bots:**
  - Phase 2 timing exact: each tick the bots think first, then she acts (NPCs before players), then all move - so
    out the tick two before her beat, back in on the beat itself: three ticks beside her each cycle (Wiki: "3 safe
    ticks"). Tested earlier with a two-tick margin: 0 slams and 48 hits in a run; the exact timing is in.
  - No sip on a step-out tick (phase 2) or while it should be getting behind its pillar (phase 1) - kofi saw the
    rhythm lost after the first pillar.
  - Homing nylocas: never run past or beside her; back in via the tile a step out from its side.
  - Phase 3: the King tanks - she locks onto him; beside her with the scythe, a step away the tick two before each
    of her attacks so she can't melee him, she follows, he swings again. The others bow from 2-6 tiles. Green ball
    bounced only below 85% (Wiki: worth it only if it would leave under ~10).

## Verzik's exit to the vault (2026-11-03)

- `EXITS.VERZIK` (`vault: true`): her treasure room door (3167, 4324), used from (3167-3169, 4322).
- On her kill `Team.vaultTalk` queues one opener and one or two replies from `VAULT_TALK` (about finally looting), beside King of TOB's kill call (`VERZIK_CALLS.kill`, now 21 lines).
- Each bot waits `VAULT_EXIT_DELAY` (8-17 ticks, 5-10 s), then `TobBot.intoVault` runs it to its door tile and through. The first one through opens the vault (`raid.advance`), and the rest follow (`raid.follow`). `enteringVault` stops a bot already passing from being sent twice. In `toNextRoom` the bots also run to the door rather than going through from where they stand.
- The vault door has no animation of its own in the cache (loc 32738, "Treasure room", Enter), so entering uses the raid's normal red fade.
- Tested: the loot chat went out, the first bot was through about 9 s after the kill, and all four were in the vault about 20 s after.

## The vault (2026-11-03)

- `Rewards`: each player is given a random one of the five chests (`slots`). Verzik's door is placed again in the vault room, because hers went when her room was destroyed. Each chest's loot is announced to the raid as it's opened ("<name> received a drop: ...", Nex's colour) and kept in `openedLoot`. `isUnique(id)` is exported.
- `TobBot.lootChest`: `Team.planLoot` waits for everyone in the raid, the owner too, to be in the vault. Then, after `CHEST_LOOT_WAIT` (2-4 ticks), each bot walks (not runs) to a free side tile of its 3x3 chest, one by one (`CHEST_LOOT_GAP`). There it waits until the owner's chest is open, while `Team.vaultWait` has one say a `VAULT_LOOT.wait` / `King.VAULT.wait` line every 10-20 ticks.
- After the owner opens theirs, `Team.planOpen` gives each bot its turn, a random order with the glowing chest always last. A glowing chest gets a `prePurple` line first (the King's are about his kill count and the scythe). `room.openChest` does the animation and model swap and runs `claimPetLoot`, so Lil' Zik spawns and follows the bot. The loot then goes to the drop book (`DROPS.record`, uniques as rare) and the bot's chest is emptied. The King says his kill count, which is his drop book "tob" kills.
- `Team.reactToLoot`: the bot's own line, then every other bot for a purple (`gz`) or one or two for a plain chest (`unlucky`). The owner's chest gets the same reactions.
- Tested (purple and pet forced on the test copy): all of the above, with five Lil' Ziks spawned, one beside each owner.

## King of TOB, a real king (2026-11-03)

- `King.START_KC` (5000), `PET_KC` (2213), `START_RARES` (about 150 purples: 5000 / 9.1 team uniques x his ~30% damage share, split 8/2/2/2/2/2/1 of 19, plus Lil' Zik). This is a guess, not a simulation.
- `Team.kingPet` (every `KING_PET_CHECK` ticks, once he's registered) seeds his drop book once ever (`Memory dropBook.seed`: kills raised, never dry from it, `totals` kept). It also summons his Lil' Zik through the Pets plugin's new `pets:summon` event if none is following.
- `Memory`: a section with `totals` adds each new rare to them in `record`. `totals(bot)` reads them, for chat later.
- Tested: he looted at kc 5001, his totals are there, and Lil' Zik was beside him in Verzik's room.

## A bot's purple, sold and split at the Grand Exchange (2026-11-03)

- `Split.TheatreOfBlood.js` (`GeTrip`) is made in `lootChest` when a bot opens a unique. `Team.process` starts it once every bot has looted and the vault talk is all said. A purple still to be opened keeps the team in the vault even if the owner leaves first.
- The steps:
  - Each bot leaves the raid (`raid.leave`) in a random order, `LEAVE_GAP` apart.
  - It runs to a Ver Sinhaza bank tile (3649-3652, 3208), banks its bag (emptied), and uses a house tablet (`TeleportType.TELE_TAB`) to Rimmington's portal.
  - 15-19 ticks later the jewellery box (`NORMAL`) takes it to the Grand Exchange (3161-3168, 3477-3482).
- The seller PMs the owner 3-8 ticks after landing (`friends:send-private-message`, or a "From" chat line if their private chat won't take it). It then sells at a clerk (3164-3165, 3486/3493) for 33-50 ticks, at the item's GE value. Its bag gets the owner's fifth in coins.
- In sight (12 tiles) it walks to the owner and sends a trade request every 25 ticks, with a reminder PM every 150. The trade is real: its hooks put the coins in and it accepts both screens. The trade is done when its coins drop.
- The other bots' fifths are simulated after that, one by one: each walks to the seller, gets a give line, and says thanks. King of TOB's fifth goes to `Memory.addCash`, a BigInt string with no 2,147m cap, said by `formatCash` as k/m/b/t/qt/qn.
- At the end each says bye and teleports out (Lumbridge), then logs off. If the owner logs out or doesn't come in 15 minutes, the bots split it among themselves and go.
- Tested (purple forced on the test copy):
  - A hilt sold for 28.8m, and the owner got 5,773,884 coins in a real trade.
  - The three bot splits came after, and the King said "5.7m made in my theatre".
  - All four logged off with no errors.

## Verzik's phase 2 landing, death, and the room bar (2026-11-03)

- `P2_RISE`: she changes form once 8111 (off the throne, 4 ticks in the cache) is done, not after 3. Her first phase 2 attack is 2 ticks after she lands (`ticks = -2`). No placement on landing now (it flashed). The form changes in place and 8112 is cleared with DEFAULT_RESET_ANIMATION on the same tick. The Smooth NPC transforms session found the client handles in-place changes; the T-pose was an old game tab.
- `DEATH`: after 8128 (2 ticks) she becomes 8375, placed centred in her old 7x7 (the re-add gives the client its own 8129). 8129 is played, and she's removed after its 8 ticks (was 5).
- `refreshHealthBars`: at 0 hitpoints, or when the boss's bar goes away, the bar shows empty for `BAR_EMPTY_TICKS` (2) before it's removed. Before, it went straight from its last value, never below 1/1000, to removed.


## Vault chat fixes (2026-11-03, late)
- `reactToLoot(who, rare, except, item, cabbage)`: the bot with the glowing chest never gives a plain chest's "unlucky" line; a cabbage chest (no damage) gets `VAULT_LOOT.cabbage` / `cabbageOwn`, and `noCabbage()` drops "at least it's not a cabbage" lines everywhere else.
- The owner leaving first: the King's kc (`team.kingKc`) is pushed before `trip.start()`, so the order stays gz, kc, "off to the ge".
- `Bosses.BossBots.elsewhere()` picks from every group boss and raid (`GROUP_CONTENT`) as well as the bots' bosses, never the current place (kofi: Nex may come up at the Theatre). `tests/boss-bots.test.cjs` now only forbids Nex's fight talk (smoke, torva, zaros phase) at ToB. 11 of 11 pass.

## Loot points, per-item talk and test tools (2026-11-03, night)
- `Rewards.raidPoints` (Wiki `Module:Theatre of Blood calculator`): for every raid player, human or bot, 3 per room fought, -4 per death, MVP points (Maiden 2, Bloat 2, Nylocas 1, Sotetseg 1, Xarpus 2, Verzik 6) to each room's top damage. Team fraction = team / (18 x fighters + 14) scales the 1/9.1 unique and commons; personal points weight the unique and scale clue/pet; 0 points = cabbage. Tested: Verzik-only run 21/104 (small commons), flawless 104/104 = 11%.
- `FORCE_BOT_PURPLE` removed. `::tobmaxpoints` (`raid.maxPoints`, potato Theatre > More...) gives everyone full points to the vault and a certain purple. Tested: 104/104, a Sanguinesti staff to a bot.
- `RaidState.tellPoints`: each room's kill tells the human its points (fight, MVP, deaths) and raid total.
- `onAreaLeave`: a member who leaves the raid area by a teleport the raid doesn't track is removed a tick later if outside the Theatre box (all rooms and the vault are inside it).
- Party HUD (28) moved to 161:8 (overlay_hud) from 161:1; kofi saw no overlay. Untested in a client.
- `VaultTalk.TheatreOfBlood.js`: own/king/seen lines per chest item; King's own loot, cabbage, mine/seen, purple tally before kc; `kingSellBack` after a how-to-use quip on a bot's purple, else 35% `kingJealous`.
- Party HUD orbs: script 2297 gates them on script 1935 (instance = x >= 6400). Client fix client/rs/cs2/StaticInstances.ts (Cs2Vm answers 1935 with 1 inside the Theatre box); HUD back on 161:1; openHud closes it in REWARDS. Seen in a browser client: five orbs in the Theatre.
- ::tobloot / ::tobroom REWARDS set raid.maxPoints (full points, certain purple) since they skip the raid.
- One boss bar: the party HUD's room bar (varbits 6447-6449) is no longer sent; `RaidState.bossBars` shows the BossHud bar (boss name and hitpoints) to every human in the fight, not only an invisible watcher (`watcherHud` is now a no-op), and `closeHud` hides it.
- HUD names: script 2298 draws each orb from varbit 6442+slot (health 1-27, 30 dead, 31 elsewhere) and varc string 330+slot (the name, first letter shown, "Me" for your own slot via varbit 6441, full name on hover). The names were sent only as each player arrived, so bots added later showed "-". `RaidState.refreshNames()` re-sends them (with each viewer's slot) on every add and arrival.
- HUD order: `RaidState.hudOrder()` puts King of TOB in the top slot when he is in the raid (display only; `raid.players` keeps its order), used for the names, each viewer's slot and the statuses.
- Barrage splash (MagicCombatMethod): secondary hits skip handleAfterHitEffects, so they never showed the spell; each now plays the spell's endGraphic (or the splash, 85) as its own hit lands (HitDamage.onApplied), and uses the main target's hitDelay so every caught target is hit at once. Chinchompa splash already used the primary's delay and stays graphic-free on secondaries.
- Freezes on NPCs take hold a tick before the hit shows (CombatSpell.onHitCalc Task at hit.getDelay(); NPC hits land a tick after their delay). barrageLead no longer adds NPC_HIT_TICK. Maiden: a crab frozen while stepping in holds until thawed; a consuming crab is untargetable and MaidenRoom.modifyHit zeroes its hits.
