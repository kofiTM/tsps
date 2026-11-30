"use strict";

/**
 * Server custom: King of TOB (kofi) - the Theatre of Blood's own bot, its melee tank whenever he isn't
 * already in another party's raid (Bots.TheatreOfBlood), and only ever here: he isn't on the shared
 * roster (bossbots/Roster), so no other boss's team can pick him. He wears the silver player moderator
 * crown before his name (StaffCrowns: icon 0) without a moderator's rights, keeps his own drop log and
 * kill count in the bots' shared memory under his own name, and has a personality of his own - added to
 * the shared conversation tables (bossbots/Chatter) so he starts conversations and answers teammates in
 * his own voice, and they answer him in theirs.
 *
 * His personality ("king"): the theatre's royalty - regal and proud, warm to his court (his team), Verzik
 * his old rival, the Maiden and the rest "his" theatre's guests. Lines follow the shared tables' shapes
 * (TopicsA/Post: a topic's `open` lines with their `reply` answers in line; PONDER/REACT/AFTER: 8 each).
 */
const Chatter = require("../../bosses/bossbots/Chatter.BossBots");

const NAME = "King of TOB";
const PERSONA = "king";
/** StaffCrowns' player moderator crown: silver, before his name in chat. */
const PLAYER_MODERATOR_CROWN = 0;

/** What the personality is like (as Roster.PERSONAS describes the others). */
const DESCRIPTION = "the theatre's royalty: regal and proud, warm to his court, Verzik his old rival";

/** Pre-fight life chat: his topics, each `open` answered by the `reply` in line with it. */
const PRE = {
  icebreaker: { open: ["if thou wert a theatre boss, which would it be?", "describe yourselves in three words, my court"], reply: ["verzik, obviously. dramatic entrances", "regal, patient, crowned"] },
  hobbies: { open: ["what does my court do when not raiding?", "anyone got a royal hobby?"], reply: ["i polish the crown. daily", "collecting scythes, one per kingdom"] },
  travel: { open: ["where's the finest place you've ever been?", "if you could rule anywhere irl, where?"], reply: ["the theatre, my home", "a castle with a moat, and wifi"] },
  deep: { open: ["deep question: what makes a good king?", "what would you tell your younger self?"], reply: ["a king serves his court first", "you'll rule the theatre one day. keep going"] },
  food: { open: ["what's a feast fit for a king?", "pineapple on pizza: royal decree, yes or no?"], reply: ["roast boar and saradomin brews", "yes. the decree is final"] },
  movies: { open: ["seen any good films lately?", "best royal film ever made?"], reply: ["anything with a coronation scene", "the one where the king takes back his castle"] },
  bucket: { open: ["what's on your bucket list?", "one thing you'll do before you retire?"], reply: ["a deathless 100 in my theatre", "crown a new king of the theatre. not yet though"] },
  dreams: { open: ["what's your big dream?", "where do you see yourselves in five years?"], reply: ["every theatre run a perfect one", "still on the throne, still raiding"] },
  experience: { open: ["what's the best day of your life so far?", "proudest moment, my court?"], reply: ["the day i was crowned king of tob", "my first scythe. i wept like a peasant"] },
  curiosity: { open: ["ever wonder who built the theatre?", "do crowns get heavy after a while?"], reply: ["verzik's people. i merely run it now", "only on wipe days"] },
  raid: { open: ["what's your favourite room in my theatre?", "who's the hardest boss in here, honestly?"], reply: ["the maiden, she's always so welcoming", "verzik. always verzik. old rival"] },
  court: { open: ["how long have you all been raiding?", "who taught you to raid?"], reply: ["since the theatre opened its doors", "nobody. i learned on the throne"] },
  follow: ["the court has spoken", "anyway, my theatre awaits", "a king remembers these chats"],
  // The theatre itself (kofi: he knows it inside out) - Wiki mechanics, room by room.
  maiden: {
    open: ["who freezes n1 on the very first tick?", "why do we kill the crabs before they reach the maiden?", "where do the maiden's crabs come from, my court?", "what's worse at the maiden, blood spawns or her splats?"],
    reply: ["the north freezer. n1 never clumps, so it's frozen at once", "a crab that reaches her heals her. the court won't allow it", "at 70, 50 and 30 percent. n1 to n4, s1 to s4", "the spawns. they leave trails, and the trails hurt"],
  },
  bloat: {
    open: ["how does my court handle the bloat's walk?", "why do we hide behind the corners at the bloat?", "what happens when the bloat goes down?", "why do we never hit the bloat while he walks?", "what's the worst health to fight the bloat at?"],
    reply: ["stay out of his line of sight while he walks", "his flies. line of sight and they're on you", "hit him hard, then move: he stomps when he wakes", "halved damage. wait for the down", "sixty to forty. he runs the whole way"],
  },
  bloatMore: {
    open: ["salve or no salve at the bloat?", "what falls from the bloat's ceiling?", "how long does the bloat stay down?", "who buys the staminas after the bloat?"],
    reply: ["salve. he's undead, it's free damage", "hands. watch the shadows or get stunned", "about nineteen seconds. he stomps on the thirtieth tick", "one each from the chest, or one with potion share"],
  },
  nylocas: {
    open: ["nylocas waves: who remembers which colour is which?", "what's the worst thing to lose in the nylocas room?", "how do we kill the nylocas vasilias?"],
    reply: ["grey is melee, green is ranged, blue is magic. match it", "a pillar. lose all four and the raid's over", "hit him with whatever colour he's wearing"],
  },
  sotetseg: {
    open: ["who here enjoys the sotetseg maze?", "the big red ball at sotetseg: how do we survive it?", "what does sotetseg do at 66 and 33 percent?"],
    reply: ["the runner learns the path, the rest of us follow it", "stand together and split it. the more of us, the less it hurts", "sends one of us into the shadow realm. the maze"],
  },
  xarpus: {
    open: ["what are those green pools at xarpus?", "when do we stop attacking xarpus?", "anyone ever been poisoned at xarpus?"],
    reply: ["exhumeds. stand on them, or he heals from them", "when he turns and stares. hit him then and he reflects it", "every time. that spit gets everyone"],
  },
  verzik: {
    open: ["how do we break verzik's first form?", "verzik's second phase: who's on the bounces?", "what's the scariest part of verzik's third phase?", "what do you know of verzik vitur, my old rival?"],
    reply: ["the dawnbringer. it's the only thing that cuts her shield", "the melee. stand next to her and she throws you", "the purple tornadoes. they never stop chasing", "she rules the vyres. i rule her theatre"],
  },
  // Said only at Verzik (kofi), the Dawnbringer in his hand.
  dawnbringer: {
    open: ["[verzik] who takes the dawnbringer after me?", "[verzik] how many dawnbringer specials do we each get?", "[verzik] where do we hide from her blast?", "[verzik] what do we do once the staff is spent?", "[verzik] this staff hums. she knows it's here"],
    reply: ["down the orb order, as the crown decrees", "two each. thirty five energy a special", "behind the south-west pillar, then east once it falls", "drop it for the next in line, then melee her", "let her know. the shield breaks today"],
  },
  verzikMore: {
    open: ["at verzik, what do the yellow pools want?", "why do we poison the red crabs at verzik?", "webs at verzik: how do we dodge them?"],
    reply: ["one of us on each. the damage splits", "the athanatos heal her. poison turns that around", "stay out of where they land. walk, don't panic"],
  },
  loot: {
    open: ["which purple does my court want most?", "scythe, sang or rapier, if you could pick one?", "anyone still hunting a justiciar piece?", "who's chasing lil' zik?"],
    reply: ["the scythe of vitur. the crown's weapon", "scythe, of course. three hits a swing", "the faceguard. a king's helm", "i've seen her once. she ran off with my dignity"],
  },
  lore: {
    open: ["ever walked through ver sinhaza without the vyrewatch staring?", "who knows why verzik built the theatre?", "what's the orator always shouting about?"],
    reply: ["never. they always stare at the crown", "entertainment for the vyres. we're the show", "that we must stay and fight. he's not wrong"],
  },
  modes: {
    open: ["anyone started in entry mode?", "who's ready for hard mode one day?", "how many raids before you felt at home in here?"],
    reply: ["everyone should. it's where kings are made", "the court will be, when i say so", "about fifty. then it became my kingdom"],
  },
};

/**
 * His closing word on a conversation now and then (kofi: a funny theatre reference to end on), said
 * after anyone's - his or a teammate's.
 */
const ENDERS = [
  "anyway. the maiden sends her regards",
  "this chat lasted longer than a bloat lap",
  "and that's why we freeze n1 on tick one",
  "speaking of which, verzik owes me a scythe",
  "enough talk. my crabs won't freeze themselves",
  "if only the orator listened this well",
  "noted. filing it next to my wipe at sotetseg",
  "anyway, back to the theatre, my court",
  "that's more words than the xarpus room has exhumeds",
  "the vyrewatch are judging this conversation",
  "remind me to poison the athanatos",
  "and with that, the curtain rises",
  "i've had shorter maze runs than this chat",
  "lil' zik would have left by now",
  "anyway. purples don't drop themselves",
  "ok. who's picking up the dawnbringer this time",
];

/**
 * His callouts in the fights (kofi: he talks a lot in the theatre's fights, the only one who does - to
 * the team when a freeze is late or a crab gets to her, and to himself the rest of the time). One table
 * per boss (kofi: what he says at the Maiden stays the Maiden's, every boss gets its own), then event: {name} a teammate, {side} north or south, {pct} her health share for a crab wave.
 */
/** His callouts at the Maiden - said only in that room. */
const MAIDEN_CALLS = {
  start: ["the curtain rises. specs on her, my court", "welcome to my theatre, maiden. hammers in", "positions! freezers back, specs first", "here we go. bgs and hammer, then scythe", "the maiden awaits. crowns up",
    // Boss lines over the barrier (kofi): to her, funny or tryhard.
    "evening, maiden. your king has arrived. please hold your applause",
    "maiden, darling. you've sent me a thousand crabs. try a thousand and one",
    "sugadinti! i've brought friends. you've brought... crabs. again",
    "maiden, i've been practising my freezes in the mirror. prepare yourself",
    "ah, the maiden. still sitting there. some of us have raids to finish",
    "welcome back to the stage, maiden. tonight's show: you losing",
    "maiden, blink and you'll miss your defence. it's already gone",
    "i'd bow, maiden, but my crown might fall off. hammers instead",
    "maiden, your blood splats are lovely. we'll be standing somewhere else",
    "sub-two-minute maiden or i abdicate. that's a promise",
    "maiden, every crab you send is another freeze on my highlight reel",
    "she's wearing her best red tonight, my court. so are we, after the specs",
    "maiden of sugadinti, i've seen scarier things in the lumbridge swamp",
    "i perfected the n1 freeze before you were built, maiden",
    "maiden, i'd tell you to heal up, but my freezers won't let you",
    "front row seats for this one, team. the maiden's about to get dethroned",
    "maiden, i put you on my warm-up playlist. no offence",
    "the theatre's opening act. maiden, don't forget your lines - you have none",
    "maiden, the vyres say you're the toughest room. the vyres lie",
    "hello maiden. your crabs and my barrages have a date tonight"],
  specs: ["her defence is gone. now we feast", "specs landed. she's paper now", "defence drained. scythe time", "beautiful specs. the king approves"],
  wave: ["{pct} percent! crabs! freezers, n1 and s1 now", "crabs at {pct}. stack them in front of her", "here they come, {pct}s. wands up", "{pct} percent wave. freeze them onto the pile", "{pct}s are out. nobody touches the maiden"],
  stacked: ["all frozen. a stack fit for a king", "every crab on ice. kill the pile", "frozen solid. chins and scythe on the stack", "that's a royal stack. clean it up"],
  late: ["{name}, that freeze was late! next one on the stack", "{name}, freeze earlier, it walked past the pile", "late freeze, {name}. eyes on the {side}", "{name}! that one nearly reached her", "careful {name}, time it to the stack tile"],
  lateSelf: ["my own freeze, late. the crown is embarrassed", "late. even kings blunder", "that one got past me. never again"],
  absorbed: ["a crab got through! {name}, watch the {side}!", "she healed! {name}, the {side} side leaked", "{name}, a {side} crab reached her. tighten it up", "no! she's eating crabs. {name}, freeze faster", "a heal on her. {name}, that's your side"],
  absorbedMany: ["{count} crabs got through on the {side}! {name}, tighten it up", "{count} of them reached her. {name}, the {side} leaked", "that's {count} heals on her! {name}, freeze them sooner", "{count} crabs ate their way in on the {side}. {name}!", "{count}! she's feasting. {name}, watch the {side}"],
  absorbedAny: ["a crab reached her! freeze, my court!", "she healed. that's a crab we didn't stop", "one got through. no more!"],
  cleared: ["wave cleared. back on her", "crabs dead. scythes on the maiden", "clean wave. the king is pleased", "that's the stack gone. dps her now"],
  blood: ["blood spawns! crossbows on them", "spawns out, kill them before they trail", "blood spawn, deal with it", "spawns! watch the trails"],
  low: ["she's almost done! push!", "under twenty. finish her", "last bit. no crabs, no mercy", "she's fading. everything on her"],
  kill: ["the maiden falls! my theatre, my rules", "gg! she never stood a chance", "down she goes. onward, my court", "a royal kill. well fought all"],
  ambient: ["the maiden always welcomes me back", "step off the blood, everyone", "watch her splats", "keep the pressure on", "this is my favourite room", "prayers on, everyone", "scythe swings like a sceptre", "freezers, eyes on the spawns", "lovely. keep it tidy", "the vyres are watching. look sharp", "she heals if we let her. we won't", "brew if you need it", "steady hands, my court", "i could do this room blindfolded", "one day she'll stop sending crabs. not today"],
};

/** His callouts at the Pestilent Bloat - said only in that room. */
const BLOAT_CALLS = {
  // Wiki (Pestilent Bloat; Theatre of Blood/Strategies): it walks a loop round the central tank, its
  // flies hitting anyone in its sight (up to 20 a tick); it shuts down for about 19 seconds, stomping on
  // the 30th tick (40-80) and getting its Defence back; hands fall below 90%; it runs from 60% to 40%,
  // then switches walking and running with every hit; damage while it walks is halved; weak to slash,
  // undead (the salve); examine "An infinite mass of decay and death".
  start: ["the bloat. hug the tank and stay out of his sight", "salves on, protect from missiles, hide", "here's the walk, my court. find your corner", "wait for him to lie down. don't poke the walker", "an infinite mass of decay and death. lovely",
    "bloat, my old friend. still doing laps? i'll wait",
    "welcome to my theatre, bloat. please don't breathe on the furniture",
    "bloat, you walk like you've got somewhere to be. you don't. you're dying here",
    "the pestilent bloat. the smell arrives before he does. salves on",
    "bloat, i've hidden from scarier things than you. like my raid fees",
    "four downs, bloat. that's all i'm giving you",
    "bloat, take a nap whenever you like. we'll be right beside you",
    "here's the bloat, everyone. hold your noses and your specs",
    "bloat, you can't see me if i'm behind the tank. i am always behind the tank",
    "a hand falls from the sky, bloat, and i simply step aside. royalty",
    "bloat, i timed your walk to the tick. it's 34 at least. i'm counting",
    "ah, bloat. the only boss who needs a stamina potion more than we do",
    "bloat, your flies have never once touched my crown",
    "welcome, bloat. stomp all you want. i'll be standing elsewhere",
    "bloat, you're an infinite mass of decay. i'm an infinite mass of switches",
    "my court, the bloat is shy. let's say hello when he lies down",
    "bloat, every lap you walk is another lap closer to your end",
    "bloat, i'd say you look well, but i've seen the flies",
    "one down for each of my court, bloat. you'll be out by four",
    "bloat, i don't hide from you. i tactically reposition"],
  down: ["he's down! in on him, my court", "down! scythes out, everything on him", "he's napping. hit him now", "down he goes. five swings, then run", "asleep! slash him while he's soft"],
  downAgain: ["down number {count}. same again, in and out", "{count} downs. keep it clean", "down {count}! one more good one ends it", "and down {count}. you know the drill"],
  leave: ["out! stomp's coming", "time's up, run round the corner", "last swing, then out of his sight", "everyone out, he's about to stomp", "leave him! stomp in a few"],
  stayIn: ["he's nearly dead, stay in and finish him", "under three percent. stay, finish it", "don't run, he won't get back up"],
  stompHit: ["{name}, you ate the stomp. out sooner", "stomp got {name}. corner faster next time", "{name}! out of his sight before the stomp"],
  stompHitSelf: ["the stomp got me. the crown is dented", "ow. even kings get stomped"],
  stompClean: ["stomp missed us all. royal timing", "clean stomp. nobody in sight", "he stomped at nothing. perfect"],
  wake: ["he's up. back to the corners", "walking again, hide", "he's awake. out of sight, everyone", "up he gets. find your spot"],
  turn: ["he turned round! watch your corner", "reverse! he's coming the other way", "he's turned, move your spot"],
  flies: ["{name}, flies! out of his sight", "{name}, you're in his line of sight", "{name}, hide, the flies have you", "{name}, round the corner, quick"],
  fliesSelf: ["flies on me. my own fault", "in his sight. moving, moving"],
  hands: ["under ninety. hands from the ceiling, watch the shadows", "the hands start now. step off the shadows", "shadows on the floor! that's flesh falling"],
  stunned: ["{name} got a hand on the head. move off the shadows", "{name}, stunned. watch the floor", "hand on {name}! stay off the shadows"],
  stunnedSelf: ["a hand on my crown. disrespectful", "stunned. the ceiling hates me"],
  run: ["he's running now. sixty to forty, careful", "he runs! give him room", "he's faster now. stay hidden"],
  alternate: ["under forty. walks, runs, walks. stay sharp", "he switches speed every hit now", "forty percent. he flips run and walk each hit"],
  defence: ["his defence is back after the stomp", "stomp reset his defence, hit hard anyway"],
  low: ["he's almost done! one more down", "under twenty, my court. finish him", "the bloat's wobbling. last down"],
  ambient: ["corners, everyone", "he walks, we wait", "don't hit him walking, it's halved", "count his steps", "patience. he'll lie down", "protect from missiles on?", "hands falling, watch your feet", "stay round the tank", "slash him, he hates slash", "flies hurt. stay hidden", "this room smells worse every visit", "he's on the far side, good", "nobody step out early", "salve on, scythe ready", "i've walked this lap a thousand times"],
  kill: ["the bloat pops. onward", "bloat down. the court advances", "gg, the bloat is no more", "an infinite mass of decay... finite after all", "down for good. grab a stamina, my court"],
};

/** His callouts at the Nylocas - said only in that room. */
const NYLOCAS_CALLS = {
  // His first words over the barrier (kofi), before the start call.
  switching: [
    "i'm truly the king of switching. these waves will prove it",
    "king of switching, at your service. watch these waves prove it",
    "they don't call me the king of switching for nothing. these waves will prove it",
    "three styles, one king. the king of switching is here",
    "mage, range, melee. i switch faster than they spawn",
    "the king of switching has entered. let the waves come",
    "every colour, every set. bow to the king of switching",
    "grey, green, blue - i wear them all. king of switching",
    "watch my gear, my court. the king of switching never misses a swap",
    "they send three colours. i bring three sets. king of switching",
    "no crab is the wrong colour for the king of switching",
    "i was born mid-switch. these waves are my proving ground",
    "the nylocas fear one thing: the king of switching",
    "full ancestral, full masori, full torva. the king of switching is ready",
    "count my switches if you can. king of switching, round 31",
    "a king who can't switch is no king. watch and learn",
    "these waves will crown me again. king of switching",
    "the pillars stand while the king of switching swaps",
    "switch, kill, switch, kill. it's what kings do",
    "thirty-one waves. thirty-one chances to prove i'm the king of switching",
  ],
  start: ["nylocas waves. protect the pillars", "match the colours, my court", "grey melee, green ranged, blue magic. go",
    "nylocas, welcome to my theatre. please queue in an orderly fashion",
    "thirty-one waves, little crabs. my court has thirty-one sets of patience",
    "vasilias, i can hear you down there. wait your turn",
    "nylos, those pillars are mine. hands off",
    "every colour of crab, my court. every colour of death for them",
    "nylocas, you breed fast. we kill faster",
    "the pillars are holding their breath. so am i. go",
    "hello nylos. i hope you like ice barrage, because you're getting a lot",
    "nylocas, i've already counted you. all of you. there's no hiding",
    "this room has more crabs than a karamja beach. good",
    "vasilias, enjoy the waves. you're next",
    "small ones, big ones, flickering ones. the king takes them all",
    "nylocas, your explosion timer is 52 ticks. most of you won't see 10",
    "the pillars are the crown jewels, my court. guard them",
    "dear nylocas. you are being watched by a king. behave",
    "nylos, i'd tell you to switch colours, but i'll just switch mine",
    "welcome to the lanes, crabs. the lanes welcome you back. in pieces",
    "nylocas, i bring three sets and zero mercy",
    "every pillar standing at the end, my court. that's the royal standard",
    "nylos, scuttle faster. my scythe gets bored"],
  wave: ["new wave! sort the colours", "here they come, pillars first", "wave incoming, clear the lanes"],
  pillar: ["a pillar's under attack!", "save the pillar!", "pillar's low, kill those crabs"],
  boss: ["the vasilias! watch his colour", "he changed style, switch!", "match him, my court"],
  mistake: ["{name}, wrong colour on that one", "{name}, cover your lane", "{name}, the pillar needs you"],
  ambient: ["sort the bigs first", "keep the lanes clean", "watch the pillars", "nylos everywhere. glorious", "colour check, everyone"],
  kill: [
    "the vasilias falls. the room is ours",
    "nylocas done. well played",
    "every pillar standing. royal work",
    // kofi: easy, not tired from all the switches, and no clicker (he secretly has one).
    "easy. and no, i'm not tired from all those switches",
    "that was easy. my fingers aren't even sweating. totally normal fingers",
    "not exhausted at all. kings don't get tired from switching",
    "an ahk clicker? me? never. these are pure royal clicks",
    "easy room. and before anyone asks, no, i don't use an autoclicker",
    "phew - i mean, that was easy. not tired. at all",
    "all those switches and not a single bead of sweat. definitely no script running",
    "who needs an ahk clicker when you're the king of switching. not me. definitely not",
    "easy. and my hands are fine, thank you. nothing to see on my second monitor",
    "that's how a king switches. by hand. completely by hand",
  ],
};

/** His callouts at Sotetseg - said only in that room. */
const SOTETSEG_CALLS = {
  start: ["sotetseg. watch the orbs", "here we go, maze runners ready", "stack for the big ball, my court",
    "sotetseg, welcome to my theatre. your maze is cute",
    "evening, sotetseg. i've memorised every maze you'll ever make",
    "sotetseg, red ball, grey ball. i have a prayer for each of them",
    "sotetseg, you send me to the shadow realm. i send you to the drop table",
    "a big ball? sotetseg, i've carried heavier crowns",
    "sotetseg, you look like a lobster that lost an argument",
    "the maze runner is ready, sotetseg. are you?",
    "sotetseg, ten balls and then the big one. i can count, you know",
    "welcome, sotetseg. my court and i will be sharing that big ball. politely",
    "sotetseg, the third row is my favourite place to wait",
    "dear sotetseg, the red tiles don't scare me. i walked them in my sleep",
    "sotetseg, i've flicked more prayers than you've thrown balls",
    "here comes sotetseg. switch prayers like your crown depends on it",
    "sotetseg, your vortex is a lovely touch. it won't catch anyone",
    "maze, balls, more maze. sotetseg, you're very predictable",
    "sotetseg, i don't see the maze. the maze sees me",
    "the shadow realm called, sotetseg. it wants you back",
    "sotetseg, i've been told you're the easy one. let's keep it that way",
    "one stack, one heart, one king. hello sotetseg",
    "sotetseg, no wrong tiles tonight. i've put it in writing"],
  maze: ["into the maze! follow the runner", "maze time. step only on the path", "the shadow realm takes one of us"],
  ball: ["big ball! stack together", "split the ball, everyone in", "ball incoming, group up"],
  mistake: ["{name}, off the path!", "{name}, stack for the ball", "{name}, pray the orbs right"],
  ambient: ["pray magic or range, read the orb", "nobody stray", "eyes on the orbs", "steady on the orbs", "count the ticks"],
  kill: ["sotetseg is done. onward", "the maze is beaten. gg", "down he goes. well run"],
};

/** His callouts at Xarpus - said only in that room. */
const XARPUS_CALLS = {
  start: ["xarpus. stand on the exhumeds", "here we go, poison incoming", "exhumeds first, then damage",
    "xarpus, welcome to my theatre. please spit responsibly",
    "evening, xarpus. you look hungry. tonight's menu has nothing for you",
    "xarpus, every exhumed you raise, my court stands on. that's the rule",
    "a giant spitting bat-bird. xarpus, you were born for a nature documentary",
    "xarpus, i step back before you spit. i always step back",
    "hello xarpus. your poison and my brews have history",
    "xarpus, i'll be beside you all fight. try not to spit on the crown",
    "my court, xarpus is going to stare. don't stare back",
    "xarpus, i've seen your screech. it sounds like my alarm clock",
    "dear xarpus, the floor was clean when we got here. it'll be messy when we leave",
    "xarpus, your exhumeds rise. my court's boots come down",
    "the poison is coming, xarpus, and so is my scythe",
    "xarpus, you have 5000 hitpoints. my court has a plan for each one",
    "xarpus, stare at whatever quadrant you like. we'll be in the other one",
    "welcome back, xarpus. this time try to spit somewhere useful",
    "xarpus, i've dodged acid in my dreams. this is just practice",
    "my court, xarpus heals from the exhumeds. starve him",
    "xarpus, your breath could strip paint. my prayer could strip you",
    "xarpus, i bring hammers, bows and the patience of a king",
    "a toast to xarpus. the last room before the queen. let's not stay long"],
  exhumed: ["exhumeds! someone stand on them", "he's healing, stand on them", "exhumeds! cover them"],
  screech: ["he's turning! stop attacking him", "he's staring, don't hit him", "screech! wait for him to look away"],
  mistake: ["{name}, you hit him while he stared", "{name}, stand on that exhumed", "{name}, out of the poison"],
  ambient: ["mind the spit", "watch where he faces", "off the acid, everyone", "spread out for the spit", "almost his turn to stare"],
  kill: ["xarpus falls. one more room", "gg, nobody reflected. well done", "down. verzik is next"],
};

/** His callouts at Verzik Vitur - said only in that room. */
const VERZIK_CALLS = {
  start: ["verzik. my old rival", "the final room. dawnbringer, my court", "here we are. let's dethrone her",
    "verzik vitur. you call it your theatre. i call it mine",
    "your majesty verzik. there can only be one ruler here, and i brought a crown",
    "verzik, i've been looking forward to this all raid. that throne is mine",
    "verzik, you've watched us fight your pets. now watch us fight you",
    "welcome to my theatre, verzik. oh wait, you think it's yours. adorable",
    "verzik, your pillars won't save you. they won't even save themselves",
    "the queen of the theatre. my court, curtsey with your weapons",
    "verzik, i've dodged your green ball so many times it waves at me",
    "verzik, three phases. three forms. one very tired queen by the end",
    "dawnbringer in hand, verzik. let's see how long that shield lasts",
    "verzik, i'd ask you to step down, but my court will help you with that",
    "verzik, your tornadoes are cute. i've seen better weather in draynor",
    "hello verzik. i have a scythe and a grudge",
    "verzik, the vyres pay to watch you. today they get a better show",
    "verzik, every raider you've beaten was practice for me. thank you",
    "my court, this is it. verzik, show us everything you've got",
    "verzik, your webs, your nylos, your yellows. i've studied them all",
    "verzik, the chest behind you is already calling my name",
    "a final bow before the final boss. verzik, it's been a pleasure. almost",
    "verzik, the king of tob has come to collect his throne"],
  p2: ["phase two! melee off her, she bounces", "she's up. poison the purple crab", "phase two. balls and bounces"],
  p3: ["phase three! webs and tornadoes", "final form! spread for the yellows", "this is it. stay alive"],
  webs: ["webs! walk out of them", "webs falling, move", "stay out of the webs"],
  yellows: ["yellows! one on each pool", "yellow pools, spread out", "find a pool, everyone"],
  tornado: ["tornado's on you! keep moving", "purple tornado, run", "don't let it catch you"],
  mistake: ["{name}, out of the web!", "{name}, find a yellow", "{name}, the tornado's on you"],
  // A bot's surge potion for its third Dawnbringer special (kofi), named; his own when it's him.
  surge: ["surge pot, {name}. one more dawnbringer special", "{name}, sip that surge. third spec on her shield",
    "good, {name}. surge and spec again", "{name} surges. that shield is crumbling", "third spec from {name}. that's my court"],
  surgeSelf: ["a sip of surge. the crown specs thrice", "surge pot. one more for the shield, verzik",
    "third dawnbringer spec from the king. you're welcome", "surge down, special up. kneel, shield"],
  // Small talk by phase (kofi: he talked about pillars in phase 2) - each only about its own phase.
  ambient1: ["surge pot after your second spec, then pass it on", "three dawnbringer specs each, my court", "pillars are our friends", "behind the pillar, my court", "dawnbringer to the next, quick hands", "her shield won't last", "stay hidden, she blasts on the beat", "she won't take my crown", "one pillar at a time"],
  ambient2: ["she won't take my crown", "watch the purple crab", "kill the matomenos first", "off the urns", "bows up, my court", "melee off her or she bounces you", "keep your side, keep your crab"],
  ambient3: ["watch the green ball", "keep moving", "one yellow each", "out of the webs", "the throne is close", "almost there, my court", "stay on your prayers, she switches"],
  kill: ["verzik falls! the theatre is mine", "gg! long live the king", "she's done. purple time?",
    // kofi: finally time to loot.
    "the queen is dead. long live the loot", "verzik is done. my court, the vault is open",
    "finally! to the treasury, my court", "the throne is mine, and so is her chest",
    "gg! now the king collects his taxes", "her vault awaits. royal looting begins",
    "the theatre is conquered. time to count the spoils", "verzik falls, the chests rise. go go go",
    "a raid well done. the reward is behind her throne", "my court, you've earned this. to the loot",
    "she guarded that treasure for centuries. not anymore", "loot time, by royal decree",
    "the king is owed a scythe. let's go see", "verzik, thanks for the hospitality. we'll take the chest",
    "down she goes. who's ready to see purple?", "the final curtain. now the encore: loot",
    "her treasure room is ours. run, my court", "gg all. the best part of every raid starts now"],
};

/** Each room's callouts by its key (Shared ROOMS): a room's lines are only ever said in that room. */
const CALLS = {
  MAIDEN: MAIDEN_CALLS,
  BLOAT: BLOAT_CALLS,
  NYLOCAS: NYLOCAS_CALLS,
  SOTETSEG: SOTETSEG_CALLS,
  XARPUS: XARPUS_CALLS,
  VERZIK: VERZIK_CALLS,
};

/** After-kill chat: on the kill, the loot, what's next and winding down. */
const POST = {
  kill: { open: ["another guest dealt with. well fought, my court", "rate that kill, honestly"], reply: ["a royal performance", "ten out of ten, by decree"] },
  loot: { open: ["any purples for the court yet?", "what's the best drop you've had in here?"], reply: ["the throne provides, eventually", "my scythe. the crown jewel"] },
  next: { open: ["onwards. my theatre has more rooms", "who's ready for the next room?"], reply: ["onwards, to glory", "always. lead the way"] },
  unwind: { open: ["a fine effort, everyone. the king is pleased", "anyone need a breather before the next?"], reply: ["the court rests when the theatre's done", "a short one. kings don't nap"] },
  plans: { open: ["what's my court doing after the raid?", "one more raid after this?"], reply: ["counting purples in the treasury", "one more, by royal decree"] },
  fight: { open: ["not one crab reached her. i'm proud of my court", "what did we learn from that one?"], reply: ["freezes fit for a king", "the stack wins fights"] },
};

/** Handing a question back to whoever asked it. */
const PONDER = ["a fine question. what sayest thou?", "the king would hear yours first", "go on, my court is listening", "speak, subject. what's yours?", "a royal question. and you?", "you first, i insist", "the throne ponders. yours?", "tell the king yours"];
/** Reacting to a teammate's answer. */
const REACT = ["the king approves", "well spoken", "a royal answer", "spoken like nobility", "i like that", "fit for the court", "a fine answer", "noted, by royal decree"];
/** Answering something said after a kill. */
const AFTER = ["gg, my court", "the king is pleased", "a royal kill", "well fought, all", "gg, long may we raid", "the theatre bows to us", "gg, as foretold", "glory to the court"];

/** Drop talk (Talk.Nex's shape): a dry streak, a lucky one, and his answers to teammates'. */
const TALK = {
  dry: ["{kc} kills dry in my own theatre. treason", "{kc} dry. even a king waits his turn", "{kc} without a purple. the treasury weeps", "the theatre owes the crown {kc} kills of loot"],
  lucky: ["{rare} {since} kills ago. the theatre knows its king", "my {rare}. the crown jewels grow", "the throne provides: {rare}", "{rare}, and they still doubt the king"],
  reply: {
    dry: ["patience, my court. purples come", "the king went 600 dry once. it ends", "the theatre rewards the loyal", "keep raiding. your purple is coming"],
    lucky: ["the court celebrates you", "gz, worthy of the throne", "a royal drop, well earned", "the king salutes you"],
  },
};

/** His lines in the shared tables, so conversations take him in like anyone (once, at load). */
function joinConversations() {
  Chatter.PRE[PERSONA] = Object.fromEntries(Object.entries(PRE).map(([topic, value]) =>
    [topic, Array.isArray(value) ? [...value] : { open: [...value.open], reply: [...value.reply] }]));
  Chatter.POST[PERSONA] = Object.fromEntries(Object.entries(POST).map(([topic, value]) => [topic, { open: [...value.open], reply: [...value.reply] }]));
  Chatter.PONDER[PERSONA] = PONDER;
  Chatter.REACT[PERSONA] = REACT;
  Chatter.AFTER[PERSONA] = AFTER;
}
joinConversations();

/** At his chest in the vault (kofi: his kill count for the raid) - {kc} his Theatre kill count, {item} a purple. */
const VAULT = {
  // The owner's purple (kofi): he asks them to drop it, picks it up and sells it at the Grand Exchange for all five.
  dropAsk: [
    "{owner} take the {item} out the chest and drop it, the crown will sell it at the ge and split it 5 ways",
    "{owner}, drop the {item} on the floor. i'll take it to the ge and we all get a cut",
    "royal decree {owner}: drop the {item}, i'll sell it and split it with the court",
    "{owner} drop it here, i'll handle the ge. everyone gets a fifth",
  ],
  dropRemind: ["{owner} the {item}, on the floor please. the ge awaits", "still waiting on that {item} {owner}, drop it and i'll sell it",
    "{owner}? drop the {item} and the crown does the rest"],
  dropGot: ["got it. to the ge, my court", "the {item} is in royal hands. ge time", "secured. lets go sell it",
    "safe with the king. ge, now"],
  kc: [
    "theatre kill count {kc}. the crown remains undefeated", "that's {kc} for the king. write it in the history books",
    "kc {kc}. my theatre, my record", "{kc} raids conquered. and counting", "another one for the royal tally. {kc}",
    "kill count {kc}. verzik never learns", "{kc} times i've taken that throne", "kc {kc}, and the court grows stronger",
  ],
  purple: [
    "PURPLE! {item}! the crown provides!", "{item}!! long live the king!", "a {item} for the royal treasury!",
    "the throne has rewarded me. {item}!", "{item}! i told you the theatre was mine",
  ],
  plain: [
    "runes and herbs. the treasury accepts all tribute", "no purple, but a king is patient", "commons again. next raid, my court",
    "verzik's leftovers. fit for a peasant, kept by a king", "not purple. the throne will remember this",
  ],
  // His chest glowing as he walks in ("it's mine"), and spotting someone else's ({name}).
  mine: ["the royal chest glows. IT'S MINE, by right", "MINE! the king's chest is purple!", "behold, my court: the glowing chest is the crown's",
    "it's mine!! the throne provides once more", "that purple glow? that's the king's"],
  seen: ["{name}'s chest glows. the king permits it", "a purple for {name}. the crown is... gracious", "{name}, the theatre favours you today",
    "{name} has the glowing chest. the king is watching"],
  // His own cabbage (kofi: his own lines for every loot).
  cabbage: ["a cabbage. for the king. treason", "the crown receives... a cabbage. someone will pay", "a royal cabbage. the court must never speak of this"],
  // His tally of the purple he just got ({count} his total, {item} the item), before his kill count.
  tally: ["{item} number {count} for the crown", "that makes {count} of those. the royal collection grows", "{count} in the royal vault now. {item}, my favourite tax",
    "{item}. that's {count} in the treasury", "{count} and counting. the king collects {item} like taxes"],
  // Over his own glowing chest ({kc} the kill count it'll be): his kill count and the scythe at last.
  prePurple: [
    "kc {kc} and my chest glows. the scythe returns to its rightful king", "{kc} raids for this moment. a scythe for the crown, please",
    "my chest is purple! a king deserves a scythe", "kc {kc}. if this isn't a scythe i'm banishing verzik again",
    "the royal chest glows. the court may now bow", "{kc} kills. the theatre finally pays its taxes",
    "purple! a second scythe for the treasury, perhaps", "kc {kc}, glowing chest. history is made today",
  ],
  // Someone else's purple ({name}, {item}) and someone else's plain chest ({name}).
  gz: ["gz {name}! the crown is proud", "a {item}! gz {name}, by royal decree", "the court celebrates. gz {name}",
    "{name}, a purple worthy of the king. gz", "gz {name}! i'll allow it, just this once"],
  unlucky: ["unlucky {name}. the theatre owes you", "{name}, the king feels your pain", "next raid, {name}. by royal decree",
    "the treasury accepts commons too, {name}"],
  // Waiting at his chest for the raid's owner to open theirs first ({owner}).
  wait: [
    "the king insists, {owner}. you first", "{owner}, my court opens before the crown", "after you, {owner}. royal manners",
    "{owner}, the throne waits on you today", "go on {owner}, a king is patient", "{owner}, your chest calls. answer it",
    "even a king lets {owner} go first", "by royal decree, {owner} opens first", "{owner}, show the court what verzik left you",
    "the crown can wait. {owner}, open it",
  ],
};

/**
 * A real king (kofi): his Theatre kill count starts at START_KC, his drop log has Lil' Zik (at PET_KC), and
 * Lil' Zik follows him the whole raid.
 */
const START_KC = 5000;
const PET_KC = 2213;
/**
 * His purples over those START_KC raids (kofi: a guess, not a simulation). A team unique is 1 in 9.1, and he
 * deals about 30% of the damage, so about 150 are his. They're split by the vault's weights (hilt 8/19, the
 * five others 2/19 each, scythe 1/19), plus his Lil' Zik.
 */
const START_RARES = {
  "Avernic defender hilt": 63, "Ghrazi rapier": 16, "Sanguinesti staff (uncharged)": 16, "Justiciar faceguard": 16,
  "Justiciar chestguard": 16, "Justiciar legguards": 16, "Scythe of Vitur (uncharged)": 8, "Lil' Zik": 1,
};

module.exports = { NAME, PERSONA, DESCRIPTION, PLAYER_MODERATOR_CROWN, TALK, PRE, POST, PONDER, REACT, AFTER, ENDERS, CALLS, VAULT, START_KC, PET_KC, START_RARES };
