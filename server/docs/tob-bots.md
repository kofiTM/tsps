
- Vault: bots now run (not walk) to their chests - 6-9 s instead of 12-14 (tested). The G.E. trip also logs each bot's run to the crystal (start tile, any tick it moves more than 2 tiles as "jumped", the tile it reaches) to catch the King's warp kofi saw.

- Vault chests open instantly (Rewards.openChest swaps in the same tick). Client fix: loc changes on multilocs/animated locs rebuild the square fully (locUpdates.groupOf, locs.ts, locs2.ts; onLocDel uses addedLocs id). Tested in-browser: player and purple-bot chests show open at once. Arrow over own chest does not bob (8106 not in locsAnimated) - open issue.

- Void bots carry the Fire max cape (THREE_STYLES) and wear it in every melee switch (BLOAT_GEAR, VOID_SETS.melee); one Saradomin brew fewer each for its slot. King keeps the Infernal max cape.

- Owner logout after the vault: all bots leave at once (Team.ownerLoggedOut -> GeTrip.abandon); unpaid share saved to data/saves/tob-owed-splits.json; on login the seller logs in at the GE (Split.Payback): PM, trade in sight, then off. Tested: debt saved from an unopened bot purple, payback login+PM+trade request, re-logout keeps the debt. Nex TripTeam uses the same abandon.
- Worn Fire/Infernal capes flow 4x slower (client wornFlow.ts, actor shaders only).

- Owner purple: fast gz (quick lines first), fetcher (King or tank) asks for it dropped, picks it up, GeTrip with fetcher as seller; instant leave once all looted. Tested on the test server (Avernic hilt).
- Drop news: DropNews.NpcDrops.js (boss rare < 1/100, Nex rares, ToB uniques/pet). Bot news names the human.
- Scammers: 4 bots (persona scammer, voice pker); Scam.BossBots.js; GeTrip cancels on TRADE_SCREEN, angry ~30 s, quiet bye.
- Chatter: yes/no questions never handed back with what-s-yours.
- NOTE: a checker run from the server folder wrote fake chat memory into data/saves/boss-bot-chats.json once; restored from the 23:06 backup. Run checkers from a copy.

- Vault entry: bots follow within 1-3 ticks (VAULT_PASSAGE_DELAY) and each runs to its chest ~1 s after it is in (no waiting for the whole team); claim waits for everyone. Tested. Scam anger: no repeated lines (tested).

- GE trade: seller sells at the booth, walks back to clerk.stand (trade spot), others gather (AROUND), GE_REACH 20; offerAndAccept types the coins in late and never accepts empty (fixed the empty trade). Item kept in the seller bag until the clerk sale. King quote (kingFacts) said once all looted. Tested: coins in + accepted ~10 s after trade opened.

- Drop reminders: no cap, every 25 ticks, no repeat twice running. Tested: item kept to the clerk sale and removed there; King quote said 10 s after the last chest opened.

- GE fixes: south booths only, sell/trade from clerk.stand, walkable landing (geLanding), gather skips blocked tiles, face() turns to the incoming bot, accept pressed each tick on both screens (button_delay), open trade never held by talk. Fetcher loots its own chest before fetching the drop.

- Skip-to-loot purple back to random (weighted by points, player or bot); normal raids unchanged (maxPoints only from the commands).

- "found something special" now sent when the purple chest is opened (was on vault build).
