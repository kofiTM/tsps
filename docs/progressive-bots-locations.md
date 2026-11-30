# Progressive bots: every location they know (2026-11-22)

Taken from the files the bots read: `bot-progressive.json` (starts, respawn, fence), `world.json` (F2P zones), `plugins/bots/data/object-index.json` (the bots' object index, cache osrs-242) and `npc-spawns.json`, with names from the game cache. Only what is inside their fence is listed: F2P land minus the Wilderness. Spots are grouped the way the bots group them (32x32-tile cells); x,y is the middle of the group; the place name is the nearest town or landmark.

## 1. Where they start and respawn
| Start | Tile | Spread (tiles) |
|---|---|---|
| lumbridge | 3222,3218 | 6 |
| draynor | 3093,3249 | 5 |
| varrock | 3213,3424 | 6 |
| falador | 2964,3378 | 5 |
| port_sarim | 3023,3207 | 5 |

After a death they respawn at **3222,3218** (Lumbridge). On later logins they come back where they last stood (saved every minute).

## 2. The fence
They only pick places inside world.json's `f2p` zones, minus these:
| Excluded | x | y |
|---|---|---|
| Wilderness | 2944-3392 | 3520-3967 |
| Wilderness underground | 2944-3392 | 9920-10431 |

F2P zones (world.json):
| x | y | What it is |
|---|---|---|
| 2936-3071 | 3136-3523 | Asgarnia: Falador, Port Sarim, Ice Mountain |
| 2900-2935 | 3136-3389 | Rimmington, west of Falador |
| 2976-3071 | 3072-3135 | Mudskipper Point |
| 3072-3327 | 3136-3523 | Misthalin: Lumbridge, Draynor, Varrock, Barbarian Village, Edgeville |
| 3264-3391 | 3120-3327 | Al Kharid and the desert edge |
| 3040-3159 | 3040-3135 | Wizards' Tower, south coast |
| 2940-3392 | 3522-3903 | Wilderness (excluded) |
| 2815-2967 | 3136-3210 | Karamja (boat) |
| 2808-2879 | 3216-3311 | Crandor (boat) |
| 3072-3131 | 9856-9999 | Edgeville dungeon |
| 3136-3295 | 9856-9919 | Varrock sewers |
| 3072-3135 | 9728-9791 | other (dungeon/instance) |
| 3072-3135 | 9632-9695 | other (dungeon/instance) |
| 1856-2367 | 5184-5311 | Stronghold of Security |
| 3088-3127 | 9536-9599 | Wizards' Tower basement |
| 2976-3071 | 9728-9855 | Dwarven Mine |
| 2976-3071 | 9536-9599 | Asgarnian Ice Dungeon |
| 2816-2879 | 9536-9663 | Karamja volcano dungeon |
| 2912-2943 | 9632-9663 | other (dungeon/instance) |
| 2496-2943 | 4800-4863 | Runecrafting altars (inside; talisman/tiara only) |
| 1600-1695 | 4800-4863 | other (dungeon/instance) |
| 2880-3007 | 5760-5839 | other (dungeon/instance) |
| 1984-2047 | 8960-9023 | other (dungeon/instance) |

Some zones are only reachable by boat or a members route (Karamja, Crandor, Corsair Cove, some instances); the route planner skips spots it can't walk to, so the bots just don't go there.

## 3. Combat training spots
A trainer uses the stage for its weakest trained skill (melee: lowest of Attack/Strength/Defence; otherwise Ranged or Magic), and fights any attackable NPC in that stage's combat-level band within 24 tiles of the group. Ducks are skipped.

### beginner (skill 1+, NPC levels 1-5): 852 NPCs in 135 groups
| Place | x,y | NPCs | Mostly |
|---|---|---|---|
| Lumbridge cows/farm east | 3250,3246 | 47 | Goblin 2 (36), Giant spider 2 (6), Cow 2 (5) |
| Fred's farm/chickens | 3182,3307 | 39 | Chicken 1 (18), Cow 2 (13), Cow calf 2 (4), Goblin 2 (4) |
| Fred's farm/chickens | 3185,3285 | 34 | Chicken 1 (15), Goblin 2 (11), Cow 2 (4), Ram 2 (3) |
| Fred's farm/chickens | 3150,3307 | 29 | Goblin 2 (23), Cow 2 (5), Cow calf 2 (1) |
| Lumbridge cows/farm east | 3253,3283 | 26 | Cow 2 (17), Cow calf 2 (8), Chicken 1 (1) |
| Stronghold of Security | 1871,5198 | 25 | Rat 1 (23), Goblin 5 (2) |
| Champions' Guild | 3185,3339 | 23 | Cow 2 (14), Chicken 1 (5), Cow calf 2 (4) |
| Stronghold of Security | 1875,5231 | 22 | Rat 1 (20), Goblin 5 (2) |
| Lumbridge | 3250,3221 | 21 | Goblin 2 (14), Woman 2 (3), Rat 1 (2), Man 2 (2) |
| Stronghold of Security | 2001,5197 | 21 | Rat 1 (21) |
| Goblin Village | 2957,3502 | 18 | Goblin 5 (18) |
| Stronghold of Security | 2033,5194 | 17 | Rat 1 (17) |
| Lumbridge | 3213,3211 | 16 | Rat 1 (10), Man 2 (4), Woman 2 (1), Imp 2 (1) |
| Varrock sewers | 3219,9871 | 15 | Rat 1 (9), Spider 1 (3), Giant spider 2 (2), Giant rat 3 (1) |
| Fred's farm/chickens | 3183,3246 | 14 | Goblin 2 (10), Spider 1 (2), Giant spider 2 (2) |
| Varrock sewers | 3246,9868 | 14 | Rat 1 (10), Spider 1 (3), Giant rat 3 (1) |
| Fred's farm/chickens | 3158,3289 | 13 | Goblin 2 (13) |
| Fred's farm/chickens | 3207,3287 | 13 | Cow 2 (9), Goblin 2 (2), Cow calf 2 (1), Imp 2 (1) |
| Fred's farm/chickens | 3221,3298 | 13 | Chicken 1 (9), Cow calf 2 (2), Cow 2 (2) |
| Lumbridge Swamp | 3185,3185 | 13 | Frog 5 (13) |
| Rimmington | 2931,3248 | 13 | Zombie rat 3 (7), Rat 1 (5), Imp 2 (1) |
| Falador farm/south | 3020,3288 | 12 | Chicken 1 (10), Highwayman 5 (1), Rat 1 (1) |
| Falador farm/south | 3025,3307 | 12 | Cow 2 (6), Imp 2 (3), Cow calf 2 (2), Rat 1 (1) |
| Fred's farm/chickens | 3153,3250 | 12 | Goblin 2 (7), Giant spider 2 (3), Spider 1 (2) |
| Lumbridge Swamp | 3184,3162 | 12 | Frog 5 (7), Giant rat 3 (5) |

...and 110 smaller groups.

### novice (skill 10+, NPC levels 2-13): 773 NPCs in 137 groups
| Place | x,y | NPCs | Mostly |
|---|---|---|---|
| Lumbridge cows/farm east | 3250,3246 | 47 | Goblin 2 (36), Giant spider 2 (6), Cow 2 (5) |
| Lumbridge Swamp | 3212,3183 | 35 | Big frog 10 (12), Frog 5 (10), Giant rat 6 (9), Giant frog 13 (3) |
| Fred's farm/chickens | 3150,3307 | 30 | Goblin 2 (23), Cow 2 (5), Cow calf 2 (1), Farmer 7 (1) |
| Lumbridge Swamp | 3186,3185 | 27 | Frog 5 (13), Big frog 10 (9), Giant frog 13 (5) |
| Lumbridge cows/farm east | 3254,3283 | 25 | Cow 2 (17), Cow calf 2 (8) |
| Fred's farm/chickens | 3186,3313 | 21 | Cow 2 (13), Cow calf 2 (4), Goblin 2 (4) |
| Fred's farm/chickens | 3188,3284 | 21 | Goblin 2 (11), Cow 2 (4), Ram 2 (3), Farmer 7 (2) |
| Champions' Guild | 3182,3335 | 19 | Cow 2 (14), Cow calf 2 (4), Farmer 7 (1) |
| Lumbridge | 3252,3221 | 19 | Goblin 2 (14), Woman 2 (3), Man 2 (2) |
| Stronghold of Security | 1870,5223 | 19 | Minotaur 12 (10), Goblin 11 (3), Goblin 13 (3), Goblin 5 (2) |
| Goblin Village | 2957,3502 | 18 | Goblin 5 (18) |
| Lumbridge Swamp | 3184,3162 | 17 | Frog 5 (7), Giant rat 3 (5), Big frog 10 (5) |
| Fred's farm/chickens | 3158,3289 | 14 | Goblin 2 (13), Farmer 7 (1) |
| Fred's farm/chickens | 3209,3287 | 14 | Cow 2 (9), Goblin 2 (2), Cow calf 2 (1), Imp 2 (1) |
| Stronghold of Security | 1867,5201 | 13 | Minotaur 12 (6), Goblin 13 (3), Goblin 5 (2), Goblin 11 (1) |
| Fred's farm/chickens | 3186,3247 | 12 | Goblin 2 (10), Giant spider 2 (2) |
| Port Sarim | 3000,3207 | 12 | Goblin 2 (12) |
| near Rimmington | 2926,3280 | 12 | Cow 2 (10), Cow calf 2 (2) |
| Falador farm/south | 3025,3308 | 11 | Cow 2 (6), Imp 2 (3), Cow calf 2 (2) |
| Lumbridge Swamp | 3217,3161 | 11 | Frog 5 (5), Giant rat 6 (3), Big frog 10 (3) |
| Fred's farm/chickens | 3150,3250 | 10 | Goblin 2 (7), Giant spider 2 (3) |
| Lumbridge Swamp | 3160,3184 | 10 | Frog 5 (6), Giant rat 3 (4) |
| Varrock west mine | 3159,3336 | 10 | Cow 2 (6), Cow calf 2 (3), Farmer 7 (1) |
| Al Kharid | 3287,3179 | 9 | Al Kharid warrior 9 (6), Man 2 (3) |
| Dwarven Mine | 3024,9843 | 9 | Dwarf 10 (9) |

...and 112 smaller groups.

### intermediate (skill 20+, NPC levels 9-27): 581 NPCs in 116 groups
| Place | x,y | NPCs | Mostly |
|---|---|---|---|
| Stronghold of Security | 1898,5234 | 25 | Goblin 16 (8), Minotaur 27 (7), Goblin 25 (6), Wolf 11 (4) |
| Stronghold of Security | 1871,5225 | 22 | Minotaur 12 (10), Wolf 14 (5), Goblin 11 (3), Goblin 13 (3) |
| Stronghold of Security | 2165,5259 | 22 | Spider 24 (22) |
| Stronghold of Security | 1897,5198 | 21 | Minotaur 27 (16), Wolf 11 (5) |
| Stronghold of Security | 1873,5201 | 17 | Minotaur 12 (6), Goblin 13 (3), Goblin 25 (3), Goblin 16 (3) |
| Lumbridge Swamp | 3209,3181 | 15 | Big frog 10 (12), Giant frog 13 (3) |
| Lumbridge Swamp | 3186,3185 | 14 | Big frog 10 (9), Giant frog 13 (5) |
| Stronghold of Security | 2125,5272 | 13 | Spider 24 (13) |
| Barbarian Village | 3082,3440 | 12 | Barbarian 17 (5), Barbarian 10 (4), Unicorn 15 (2), Barbarian 15 (1) |
| Ice Mountain/Dwarven mine | 3017,3444 | 12 | Dwarf 10 (4), Black Guard 25 (4), Dwarf 11 (4) |
| Grand Exchange | 3210,3475,2 | 11 | Guard 21 (11) |
| Varrock sewers | 3248,9908 | 10 | Ghost 19 (3), Skeleton 21 (3), Zombie 13 (2), Scorpion 14 (2) |
| Asgarnian Ice Dungeon | 2993,9577 | 9 | Pirate 26 (9) |
| Champions' Guild | 3221,3375 | 9 | Dark wizard 20 (5), Guard 21 (3), Thief 16 (1) |
| Dwarven Mine | 3020,9813 | 9 | Dwarf 10 (8), Scorpion 14 (1) |
| Dwarven Mine | 3024,9843 | 9 | Dwarf 10 (9) |
| Varrock | 3210,3470 | 9 | Guard 21 (6), Warrior 24 (2), Monk of Zamorak 17 (1) |
| Varrock sewers | 3142,9876 | 9 | Skeleton 25 (5), Zombie 18 (3), Skeleton 22 (1) |
| Dwarven Mine | 3048,9778 | 8 | Scorpion 14 (8) |
| Falador | 2959,3381 | 8 | Guard 22 (3), Guard 19 (3), Guard 21 (2) |
| Ice Mountain/Dwarven mine | 3002,3474 | 8 | Icefiend 13 (8) |
| Varrock sewers | 3221,9901 | 8 | Zombie 24 (4), Skeleton 25 (2), Giant spider 27 (2) |
| Barbarian Village | 3080,3416 | 7 | Barbarian 10 (6), Barbarian 9 (1) |
| Karamja volcano dungeon | 2835,9655 | 7 | Skeleton 25 (7) |
| Karamja volcano dungeon | 2857,9573 | 7 | Skeleton 22 (5), Giant bat 27 (2) |

...and 91 smaller groups.

### advanced (skill 40+, NPC levels 20-45): 503 NPCs in 97 groups
| Place | x,y | NPCs | Mostly |
|---|---|---|---|
| Stronghold of Security | 1998,5196 | 28 | Zombie 44 (16), Flesh Crawler 41 (7), Giant rat 26 (5) |
| Stronghold of Security | 2165,5260 | 24 | Spider 24 (22), Scorpion 37 (2) |
| Stronghold of Security | 2031,5231 | 18 | Zombie 30 (9), Flesh Crawler 28 (4), Zombie 44 (3), Giant rat 26 (2) |
| Stronghold of Security | 1899,5199 | 16 | Minotaur 27 (16) |
| Stronghold of Security | 2041,5202 | 16 | Flesh Crawler 35 (8), Zombie 44 (6), Giant rat 26 (2) |
| Ice Mountain/Dwarven mine | 3022,3512 | 15 | Black Knight 33 (9), Fortress Guard 20 (6) |
| Stronghold of Security | 1899,5239 | 13 | Minotaur 27 (7), Goblin 25 (6) |
| Stronghold of Security | 2125,5272 | 13 | Spider 24 (13) |
| Karamja volcano dungeon | 2838,9648 | 12 | Skeleton 25 (7), Skeleton 45 (5) |
| Grand Exchange | 3210,3475,2 | 11 | Guard 21 (11) |
| Edgeville | 3120,3474 | 10 | Outlaw 32 (10) |
| Varrock sewers | 3150,9875 | 10 | Skeleton 25 (5), Moss giant 42 (4), Skeleton 22 (1) |
| Asgarnian Ice Dungeon | 2993,9577 | 9 | Pirate 26 (9) |
| Edgeville dungeon | 3124,9869 | 9 | Zombie 24 (4), Hobgoblin 42 (3), Hobgoblin 28 (2) |
| Champions' Guild | 3220,3373 | 8 | Dark wizard 20 (5), Guard 21 (3) |
| Crandor | 2832,3244 | 8 | Skeleton 25 (5), Moss giant 42 (3) |
| Stronghold of Security | 1997,5238 | 8 | Flesh Crawler 41 (6), Flesh Crawler 28 (1), Giant rat 26 (1) |
| Varrock | 3210,3469 | 8 | Guard 21 (6), Warrior 24 (2) |
| Varrock sewers | 3221,9901 | 8 | Zombie 24 (4), Skeleton 25 (2), Giant spider 27 (2) |
| near Al Kharid | 3375,3148 | 8 | Hill Giant 28 (8) |
| Asgarnian Ice Dungeon | 3013,9587 | 7 | Hobgoblin 28 (6), Hobgoblin 42 (1) |
| Falador | 2984,3340 | 7 | White Knight 36 (6), White Knight 38 (1) |
| Karamja volcano dungeon | 2857,9573 | 7 | Skeleton 22 (5), Giant bat 27 (2) |
| Edgeville dungeon | 3096,9901 | 6 | Skeleton 21 (6) |
| Falador | 2966,3339,1 | 6 | White Knight 36 (5), White Knight 38 (1) |

...and 72 smaller groups.

### expert (skill 60+, NPC levels 45-100): 252 NPCs in 27 groups
| Place | x,y | NPCs | Mostly |
|---|---|---|---|
| Stronghold of Security | 2318,5231 | 33 | Ghost 76 (12), Ankou 86 (12), Ghost 77 (9) |
| Stronghold of Security | 2157,5300 | 30 | Giant spider 50 (17), Catablepon 68 (6), Catablepon 64 (4), Scorpion 59 (3) |
| Stronghold of Security | 2323,5198 | 25 | Ankou 82 (11), Skeleton 85 (6), Skeleton 60 (5), Skeleton 68 (3) |
| Stronghold of Security | 2353,5196 | 22 | Ghost 77 (10), Skeleton 60 (8), Skeleton 68 (4) |
| Stronghold of Security | 2152,5262 | 21 | Giant spider 50 (13), Catablepon 49 (7), Scorpion 59 (1) |
| Stronghold of Security | 2129,5268 | 16 | Giant spider 50 (15), Catablepon 49 (1) |
| Asgarnian Ice Dungeon | 3055,9578 | 14 | Ice warrior 57 (11), Ice giant 53 (3) |
| Stronghold of Security | 2359,5241 | 9 | Ankou 75 (9) |
| Stronghold of Security | 2024,5190 | 8 | Zombie 53 (8) |
| Stronghold of Security | 2124,5298 | 8 | Catablepon 68 (8) |
| Karamja volcano dungeon | 2840,9615 | 7 | Lesser demon 82 (5), Skeleton 45 (2) |
| Stronghold of Security | 1991,5237 | 7 | Zombie 53 (7) |
| underground 2003,8978 | 2003,8978,1 | 7 | Ogress Shaman 82 (4), Ogress Warrior 82 (3) |
| underground 2030,8977 | 2030,8977,1 | 7 | Ogress Shaman 82 (4), Ogress Warrior 82 (3) |
| Karamja volcano dungeon | 2838,9559 | 6 | Lesser demon 82 (6) |
| Crandor | 2834,3210 | 5 | Bull shark 65 (5) |
| Karamja volcano dungeon | 2842,9639 | 5 | Skeleton 45 (5) |
| Crandor | 2867,3204 | 4 | Bull shark 65 (4) |
| Crandor | 2875,3244 | 3 | Bull shark 65 (3) |
| Crandor | 2877,3277 | 3 | Bull shark 65 (3) |
| Karamja volcano dungeon | 2875,9555 | 3 | Fire giant 86 (3) |
| Stronghold of Security | 2011,5189 | 3 | Zombie 53 (3) |
| Crandor | 2834,3279 | 2 | Lesser demon 82 (2) |
| Wizards' Tower | 3110,3157,2 | 1 | Lesser demon 82 (1) |
| underground 2009,8995 | 2009,8995,1 | 1 | Ogress Warrior 82 (1) |

...and 2 smaller groups.

## 4. Fishing spots
| Place | x,y | Spot | Options |
|---|---|---|---|
| Al Kharid | 3267,3148 | Fishing spot | Small Net, Bait |
| Al Kharid | 3276,3140 | Fishing spot | Small Net, Bait |
| Barbarian Village | 3104,3424 | Rod Fishing spot | Lure, Bait |
| Barbarian Village | 3110,3434 | Rod Fishing spot | Lure, Bait |
| Draynor Village | 3085,3230 | Fishing spot | Small Net, Bait |
| Draynor Village | 3086,3227 | Fishing spot | Small Net, Bait |
| Karamja (Musa Point) | 2923,3179 | Fishing spot | Small Net, Bait |
| Karamja (Musa Point) | 2923,3180 | Fishing spot | Cage, Harpoon |
| Karamja (Musa Point) | 2924,3181 | Fishing spot | Small Net, Bait |
| Karamja (Musa Point) | 2925,3181 | Fishing spot | Cage, Harpoon |
| Karamja (Musa Point) | 2926,3179 | Fishing spot | Cage, Harpoon |
| Karamja (Musa Point) | 2926,3180 | Fishing spot | Small Net, Bait |
| Lumbridge | 3239,3241 | Rod Fishing spot | Lure, Bait |
| Lumbridge Swamp | 3240,3146 | Fishing spot | Net, Bait |
| Lumbridge Swamp | 3240,3147 | Fishing spot | Net, Bait |
| Lumbridge Swamp | 3244,3150 | Fishing spot | Net, Bait |
| Lumbridge Swamp | 3245,3152 | Fishing spot | Net, Bait |
| Lumbridge Swamp | 3246,3155 | Fishing spot | Net, Bait |
| Lumbridge cows/farm east | 3238,3252 | Rod Fishing spot | Lure, Bait |
| Mudskipper Point | 2996,3158 | Fishing spot | Small Net, Bait |
| Rimmington | 2986,3176 | Fishing spot | Small Net, Bait |
| near Wizards' Tower | 3099,3090 | Fishing spot | Net |
| near Wizards' Tower | 3101,3092 | Fishing spot | Net |
| near Wizards' Tower | 3103,3092 | Fishing spot | Net |
| special area 2921,5807 | 2921,5807 | Fishing spot | Small Net, Bait |
| special area 2922,5788 | 2922,5788 | Fishing spot | Small Net, Big Net |
| special area 2926,5784 | 2926,5784 | Fishing spot | Small Net, Big Net |
| special area 2928,5777 | 2928,5777 | Fishing spot | Small Net, Big Net |

Their activities: net (shrimp/anchovies, level 1), fly fishing (Lure: trout/salmon, 20), lobster (Cage, 40), harpoon (tuna/swordfish, 60). Cage/Harpoon spots in F2P are on Karamja (Musa Point), which needs the Port Sarim boat; check in-game whether they can get there.

## 5. Trees (woodcutting)
Activities: normal trees (1), oak (15), willow (30), yew (60). No maple or magic activity yet.

### Oak tree: 310 in 92 places
| Place | x,y | Count |
|---|---|---|
| Runecrafting altar (inside) | 2830,4846 | 13 |
| near Wizards' Tower | 3120,3082 | 11 |
| Runecrafting altar (inside) | 2831,4819 | 11 |
| Champions' Guild | 3206,3366 | 9 |
| Draynor Manor | 3060,3342 | 9 |
| Falador farm/south | 3056,3314 | 8 |
| Draynor Village | 3118,3250 | 7 |
| near Wizards' Tower | 3091,3087 | 7 |
| Runecrafting altar (inside) | 2854,4847 | 7 |
| Runecrafting altar (inside) | 2856,4818 | 7 |
| Cooks' Guild | 3152,3410 | 6 |
| Lumber yard | 3278,3476 | 6 |
| Varrock east mine | 3290,3339 | 6 |
| Draynor Village | 3092,3290 | 5 |
| Draynor Village | 3120,3219 | 5 |
| Falador | 3017,3408 | 5 |
| Falador farm/south | 2997,3304 | 5 |
| Falador farm/south | 3028,3275 | 5 |
| Lumber yard | 3309,3435 | 5 |
| Rimmington | 2981,3207 | 5 |
| Varrock east mine | 3250,3363 | 5 |
| Wizards' Tower | 3088,3121 | 5 |
| Wizards' Tower | 3142,3113 | 5 |
| near Falador | 2934,3302 | 5 |
| near Mudskipper Point | 3057,3061 | 5 |
| near Wizards' Tower | 3148,3088 | 5 |
| Falador farm/south | 2986,3278 | 4 |
| Lumber yard | 3285,3494 | 4 |
| Lumber yard | 3311,3468 | 4 |
| Lumbridge | 3206,3246 | 4 |

...and 62 smaller places.

### Willow tree: 61 in 20 places
| Place | x,y | Count |
|---|---|---|
| Rimmington | 2966,3194 | 8 |
| Port Sarim | 2992,3181 | 6 |
| Port Sarim | 3020,3172 | 6 |
| near Crandor | 2915,3300 | 6 |
| Draynor Village | 3059,3253 | 4 |
| Fred's farm/chickens | 3164,3268 | 4 |
| Draynor Village | 3085,3235 | 3 |
| Fred's farm/chickens | 3220,3305 | 3 |
| Port Sarim | 3001,3165 | 3 |
| Port Sarim | 3015,3164 | 3 |
| Champions' Guild | 3208,3356 | 2 |
| Draynor Village | 3088,3229 | 2 |
| Fred's farm/chickens | 3178,3272 | 2 |
| Lumbridge | 3234,3240 | 2 |
| Varrock east mine | 3256,3352 | 2 |
| Edgeville | 3111,3487 | 1 |
| Edgeville | 3116,3497 | 1 |
| Varrock west mine | 3168,3350 | 1 |
| near Crandor | 2911,3304 | 1 |
| near Crandor | 2920,3295 | 1 |

### Yew tree: 19 in 15 places
| Place | x,y | Count |
|---|---|---|
| Edgeville | 3085,3474 | 2 |
| Lumbridge | 3158,3224 | 2 |
| Rimmington | 2934,3227 | 2 |
| Rimmington | 2936,3232 | 2 |
| Falador farm/south | 2996,3311 | 1 |
| Falador farm/south | 3019,3315 | 1 |
| Falador farm/south | 3041,3319 | 1 |
| Falador farm/south | 3053,3270 | 1 |
| Fred's farm/chickens | 3146,3254 | 1 |
| Lumber yard | 3266,3493 | 1 |
| Lumber yard | 3270,3470 | 1 |
| Lumber yard | 3304,3469 | 1 |
| Lumbridge | 3184,3226 | 1 |
| Lumbridge | 3229,3244 | 1 |
| Varrock east mine | 3253,3364 | 1 |

### Magic tree: 2 in 2 places
| Place | x,y | Count |
|---|---|---|
| near Kharid desert/Duel Arena | 3356,3311 | 1 |
| near Kharid desert/Duel Arena | 3368,3311 | 1 |

### Tree (normal): 1825 indexed in 149 places
Many are scenery with no Chop down option (the bots skip those). Biggest groups:

| Place | x,y | Count |
|---|---|---|
| Runecrafting altar (inside) | 2831,4818 | 57 |
| Karamja (Musa Point) | 2896,3153 | 46 |
| Runecrafting altar (inside) | 2834,4848 | 38 |
| Cooks' Guild | 3151,3405 | 36 |
| Falador farm/south | 2994,3251 | 36 |
| Karamja (Musa Point) | 2861,3153 | 36 |
| Draynor Village | 3121,3218 | 34 |
| Varrock east mine | 3312,3374 | 34 |
| Port Sarim | 2994,3215 | 32 |
| near Wizards' Tower | 3117,3087 | 32 |
| Runecrafting altar (inside) | 2856,4818 | 32 |
| Fred's farm/chickens | 3185,3246 | 31 |
| Lumber yard | 3308,3471 | 31 |
| Lumbridge | 3183,3219 | 31 |
| Draynor Village | 3119,3248 | 29 |
| near Al Kharid | 3380,3151 | 28 |
| Crandor | 2858,3285 | 27 |
| Draynor Village | 3151,3217 | 27 |
| Karamja (Musa Point) | 2868,3180 | 27 |
| Lumber yard | 3275,3507 | 27 |

## 6. Rocks (mining)
Activities: copper/tin (1), iron (15), coal (30), mithril (50). Gold, silver, clay, adamantite, blurite and barronite rocks are indexed but no activity uses them yet.

### Copper rocks: 40 in 11 places
| Place | x,y | Count |
|---|---|---|
| Varrock east mine | 3286,3364 | 9 |
| Lumbridge Swamp | 3229,3146 | 5 |
| Rimmington | 2977,3247 | 5 |
| Dwarven Mine | 3024,9800 | 4 |
| Dwarven Mine | 3031,9826 | 3 |
| Dwarven Mine | 3039,9781 | 3 |
| Varrock east mine | 3298,3316 | 3 |
| special area 2924,5811 | 2924,5811 | 3 |
| Falador | 2908,3362 | 2 |
| Varrock sewers | 3142,9878 | 2 |
| Dwarven Mine | 3040,9784 | 1 |

### Tin rocks: 47 in 16 places
| Place | x,y | Count |
|---|---|---|
| Varrock west mine | 3178,3371 | 8 |
| Varrock east mine | 3284,3365 | 6 |
| Barbarian Village | 3080,3420 | 5 |
| Dwarven Mine | 3054,9781 | 5 |
| Lumbridge Swamp | 3223,3147 | 5 |
| Falador | 2905,3358 | 3 |
| Falador | 2907,3361 | 3 |
| Dwarven Mine | 3052,9812 | 2 |
| Rimmington | 2985,3236 | 2 |
| special area 2936,5812 | 2936,5812 | 2 |
| Dwarven Mine | 3032,9822 | 1 |
| Dwarven Mine | 3033,9824 | 1 |
| Dwarven Mine | 3054,9824 | 1 |
| Varrock east mine | 3302,3316 | 1 |
| Varrock sewers | 3141,9868 | 1 |
| special area 2907,5814 | 2907,5814 | 1 |

### Iron rocks: 41 in 15 places
| Place | x,y | Count |
|---|---|---|
| Dwarven Mine | 3033,9738 | 4 |
| Lumbridge cows/farm east | 3304,3306 | 4 |
| Rimmington | 2969,3240 | 4 |
| Varrock east mine | 3286,3369 | 4 |
| Dwarven Mine | 3037,9776 | 3 |
| Falador | 2904,3354 | 3 |
| Varrock east mine | 3295,3310 | 3 |
| Varrock sewers | 3141,9874 | 3 |
| Varrock west mine | 3177,3369 | 3 |
| Dwarven Mine | 3032,9826 | 2 |
| Dwarven Mine | 3044,9770 | 2 |
| Kharid desert/Duel Arena | 3302,3284 | 2 |
| Rimmington | 2982,3234 | 2 |
| Dwarven Mine | 3053,9822 | 1 |
| Dwarven Mine | 3054,9828 | 1 |

### Coal rocks: 75 in 12 places
| Place | x,y | Count |
|---|---|---|
| Dwarven Mine | 3047,9741 | 20 |
| Dwarven Mine | 3034,9739 | 15 |
| Crandor | 2834,3291 | 7 |
| Wizards' Tower | 3145,3151 | 7 |
| Dwarven Mine | 3049,9770 | 6 |
| Barbarian Village | 3082,3421 | 4 |
| Crandor | 2836,3245 | 3 |
| Dwarven Mine | 3038,9799 | 3 |
| Lumbridge cows/farm east | 3303,3305 | 3 |
| Varrock sewers | 3138,9868 | 3 |
| Dwarven Mine | 3038,9762 | 2 |
| Falador | 2910,3364 | 2 |

### Mithril rocks: 22 in 6 places
| Place | x,y | Count |
|---|---|---|
| Crandor | 2821,3245 | 7 |
| Dwarven Mine | 3050,9736 | 5 |
| Wizards' Tower | 3145,3145 | 5 |
| Dwarven Mine | 3036,9772 | 2 |
| Lumbridge cows/farm east | 3304,3304 | 2 |
| Crandor | 2832,3297 | 1 |

### Adamantite rocks: 14 in 8 places
| Place | x,y | Count |
|---|---|---|
| Crandor | 2837,3244 | 3 |
| Dwarven Mine | 3042,9773 | 2 |
| Varrock east mine | 3299,3318 | 2 |
| Varrock sewers | 3139,9874 | 2 |
| Wizards' Tower | 3148,3146 | 2 |
| Dwarven Mine | 3034,9732 | 1 |
| Dwarven Mine | 3035,9764 | 1 |
| Dwarven Mine | 3040,9736 | 1 |

### Gold rocks: 20 in 7 places
| Place | x,y | Count |
|---|---|---|
| Rimmington | 2941,3278 | 7 |
| Karamja volcano dungeon | 2861,9578 | 4 |
| Crandor | 2861,3287 | 3 |
| Dwarven Mine | 3050,9760 | 2 |
| Lumbridge cows/farm east | 3294,3288 | 2 |
| Rimmington | 2975,3234 | 1 |
| Rimmington | 2977,3233 | 1 |

### Silver rocks: 17 in 5 places
| Place | x,y | Count |
|---|---|---|
| near Rimmington | 2941,3288 | 6 |
| Lumbridge cows/farm east | 3294,3302 | 3 |
| Varrock sewers | 3137,9878 | 3 |
| Varrock west mine | 3177,3367 | 3 |
| Varrock east mine | 3303,3314 | 2 |

### Clay rocks: 19 in 7 places
| Place | x,y | Count |
|---|---|---|
| near Rimmington | 2940,3284 | 6 |
| Dwarven Mine | 3029,9809 | 3 |
| Varrock west mine | 3181,3373 | 3 |
| Dwarven Mine | 3054,9818 | 2 |
| Rimmington | 2986,3240 | 2 |
| special area 2924,5815 | 2924,5815 | 2 |
| special area 2909,5809 | 2909,5809 | 1 |

## 7. Banks, furnaces, cooking
### Bank booths: 43 in 11 places
| Place | x,y | Count |
|---|---|---|
| Draynor Village | 3093,3243 | 8 |
| Falador | 3012,3354 | 5 |
| Varrock | 3254,3419 | 5 |
| Al Kharid | 3268,3166 | 4 |
| Edgeville | 3096,3492 | 4 |
| Falador | 2946,3367 | 4 |
| Varrock | 3186,3441 | 4 |
| Al Kharid | 3268,3169 | 3 |
| Wizards' Tower | 3121,3124 | 3 |
| Cooks' Guild | 3148,3449 | 2 |
| Lumbridge | 3208,3221,2 | 1 |

### Furnaces: 4 in 4 places
Smelting after mining uses the nearest one.

| Place | x,y | Count |
|---|---|---|
| Al Kharid | 3272,3185 | 1 |
| Edgeville | 3110,3499 | 1 |
| Falador | 2976,3368 | 1 |
| Lumbridge cows/farm east | 3226,3256 | 1 |

### Ranges / stoves / ovens: 35 in 29 places
Cooking uses fires the bots light themselves, or these.

| Place | x,y | Count |
|---|---|---|
| Varrock | 3240,3403 | 3 |
| Cooks' Guild | 3144,3453,1 | 2 |
| Cooks' Guild | 3152,3440 | 2 |
| Falador | 2969,3330 | 2 |
| Grand Exchange | 3222,3497 | 2 |
| Al Kharid | 3271,3180 | 1 |
| Al Kharid | 3292,3202 | 1 |
| Al Kharid | 3318,3138 | 1 |
| Champions' Guild | 3188,3352 | 1 |
| Cooks' Guild | 3156,3410 | 1 |
| Draynor Manor | 3052,3356 | 1 |
| Draynor Manor | 3097,3367 | 1 |
| Edgeville | 3077,3495 | 1 |
| Edgeville | 3081,3508,1 | 1 |
| Fred's farm/chickens | 3186,3275 | 1 |
| Lumber yard | 3286,3486 | 1 |
| Lumber yard | 3286,3489 | 1 |
| Lumbridge | 3212,3215 | 1 |
| Lumbridge | 3214,3248,1 | 1 |
| Lumbridge | 3230,3196 | 1 |
| Lumbridge cows/farm east | 3225,3290 | 1 |
| Port Sarim | 3019,3237 | 1 |
| Rimmington | 2970,3209 | 1 |
| Varrock | 3202,3401,1 | 1 |
| Varrock | 3219,3388 | 1 |
| Varrock | 3229,3402 | 1 |
| near Falador | 2917,3318 | 1 |
| near Mudskipper Point | 3075,3081 | 1 |
| special area 1625,4838 | 1625,4838 | 1 |

## 8. Shops
| Place | x,y | NPC |
|---|---|---|
| Al Kharid | 3316,3182 | Shop assistant |
| Al Kharid | 3316,3184 | Shop keeper |
| Edgeville | 3080,3511 | Shop keeper |
| Edgeville | 3081,3511 | Shop assistant |
| Falador | 2955,3389 | Shop assistant |
| Falador | 2957,3386 | Shop keeper |
| Karamja (Musa Point) | 2902,3146 | Shop keeper |
| Karamja (Musa Point) | 2902,3150 | Shop assistant |
| Lumbridge | 3209,3247 | Shop keeper |
| Lumbridge | 3212,3247 | Shop assistant |
| Rimmington | 2947,3217 | Shop keeper |
| Rimmington | 2948,3217 | Shop assistant |
| Varrock | 3203,3397 | Shop keeper |
| Varrock | 3205,3399 | Shop assistant |
| Varrock | 3217,3411 | Shop assistant |
| Varrock | 3218,3415 | Shop keeper |

Woodcutters and miners sometimes sell what they gather at the nearest general store.

## 9. Not used by progressive bots (other systems, for reference)
| bot-sites.json site | x,y | Kind | Inside the fence |
|---|---|---|---|
| lumbridge | 3222,3218 | skilling | yes |
| draynor_willows | 3087,3234 | skilling | yes |
| catherby_fishers | 2840,3433 | skilling | no |
| fishing_guild | 2600,3420 | skilling | no |
| edge_starters | 3080,3533 | PvP | no |
| edge_low | 3088,3534 | PvP | no |
| edge_mid | 3096,3538 | PvP | no |
| edge_med | 3102,3534 | PvP | no |
| edge_mains | 3108,3540 | PvP | no |
| edge_high_risk | 3097,3534 | PvP | no |
| magebank_high_risk | 3090,3956 | PvP | no |
| varrock_ditch | 3243,3526 | PvP | no |
