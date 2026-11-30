"use strict";

/**
 * Server custom: the Tombs of Amascut bots' own pre-fight talk (kofi, 2026-11-06), said while they walk about
 * with their owner (Bots.TombsOfAmascut). Arguments ("fights") and banter about the tombs only - nothing of the
 * Theatre of Blood or Nex. The shared boss bots' life chat (Chatter.BossBots) is mixed in too, but any line that
 * names the Theatre, its bosses or Nex is never said here (TOB_OR_NEX).
 *
 * Each conversation is a list of [speaker, text]: 0 starts it, 1 and 2 are two of the others (a conversation
 * needing a third is skipped with only two others). {owner} is the human they came in with.
 */

/** Anything of the Theatre of Blood or Nex: never said in the tombs (kofi). */
const TOB_OR_NEX = /\b(theatre|theater|tob|maiden|bloat|nylo\w*|sotetseg|xarpus|verzik|vasilias|matomenos|scythe|sang|sanguinesti|justiciar|zik|lil zik|nex|nihil|zaros|zarosian|ancient prison|frozen door|hmt|hard mode theatre|vyre\w*|ver sinhaza|blood shard)\b/i;

function allowed(text) {
  return !TOB_OR_NEX.test(String(text ?? ""));
}

/** Arguments: two (or three) of them disagree, then it's dropped or settled. */
const FIGHTS = [
  [[0, "ok who decided we're doing kephri first"], [1, "me. scabaras puzzle is free points"], [0, "free points? you stood in the wrong tile for 40 seconds last time"], [1, "the floor was lagging"], [2, "the floor doesn't lag mate"]],
  [[0, "shadow at zebak or tbow, settle it"], [1, "tbow. always tbow at zebak"], [0, "shadow with a seercull spec melts him"], [1, "you don't even bring a seercull"], [0, "...i'll bring one next time"]],
  [[0, "we're not 4-downing wardens p2 this time right"], [1, "we are absolutely 4-downing"], [0, "last time you 4-downed we wiped on p3"], [1, "that was the slam, not the downs"], [2, "it was both. it was definitely both"]],
  [[0, "whoever's on swarms at kephri, actually kill them this time"], [1, "i had chins, they just kept coming"], [0, "you had chins in your bank"], [1, "...ok that's fair"]],
  [[0, "fang or keris for kephri"], [1, "fang, it's not even close"], [2, "keris of breaching on the shield is nuts though"], [1, "breaching is for the core, not kephri"], [2, "agree to disagree"]],
  [[0, "who put the raid level up to 400 without asking"], [1, "{owner} did"], [0, "{owner} why"], [2, "more purple chance, stop crying"]],
  [[0, "akkha memory blast, who keeps getting hit by it"], [1, "not me"], [2, "not me"], [0, "then who's dying every time"], [1, "the orbs are unfair, that's who"]],
  [[0, "ba-ba boulders are a joke"], [1, "says the guy who got rocked three times"], [0, "the shadow didn't show on my screen"], [1, "turn your brightness up then"]],
  [[0, "path order is crondis, het, apmeken, scabaras. no debate"], [1, "scabaras first is faster"], [0, "faster to wipe maybe"], [2, "can we just pick one and go"]],
  [[0, "salts before wardens, everyone. not after p1"], [1, "i salt when i salt"], [0, "and then you can't hit the obelisk"], [1, "i hit the obelisk fine"], [2, "you hit it for zeros"]],
  [[0, "whoever split the nectar last raid owes me"], [1, "you drank four in a row"], [0, "i was tanking akkha"], [1, "you were standing in the fire"]],
  [[0, "invocations, are we turning on walk for it or not"], [1, "no way, the timers are tight enough"], [2, "walk for it is free raid level"], [1, "free raid level, expensive deaths"]],
  [[0, "monkey room again. who's on the roof pillars"], [1, "not doing roofs, i did them last time"], [2, "you 'did' them by running away"], [1, "tactical retreat"]],
  [[0, "who keeps taking the purple slot in the loot ranking"], [1, "the guy with the most points, obviously"], [0, "so not you then"], [1, "wow"]],
  [[0, "eight-way shadow raids are the meta, change my mind"], [1, "eight shadows and nobody brings a spec"], [0, "specs are overrated at 500"], [2, "tell that to the 400k hp wardens"]],
  [[0, "zebak waves, stand behind the jugs this time please"], [1, "i was behind the jug"], [0, "you were behind a different jug"], [2, "there's only one jug"]],
];

/** Banter: tombs talk, nobody falling out. */
const BANTER = [
  [[0, "anyone else think the wardens' slam animation is too slow"], [1, "slow until it isn't"], [2, "just pray and move, easy"]],
  [[0, "what level are we running this at"], [1, "whatever {owner} put on the board"], [0, "brave"]],
  [[0, "first lightbearer of my life dropped at 300 last week"], [1, "nice, worth like nothing now though"], [0, "still counts"]],
  [[0, "tumeken's shadow is the best thing to ever come out of these tombs"], [1, "fang says hi"], [2, "the masori set's not bad either"]],
  [[0, "anyone done a 500 solo yet"], [1, "tried once. akkha said no"], [2, "kephri said no for me"]],
  [[0, "remember to drop a supply for whoever's lowest"], [1, "honey locusts on the floor again?"], [0, "for the team"]],
  [[0, "smells like a purple today"], [1, "you say that every raid"], [0, "one day i'll be right"]],
  [[0, "is it just me or is het's puzzle the easiest one"], [1, "mirrors are easy if you can count"], [2, "so not easy for you then"]],
  [[0, "elidinis' ward on the mage switch?"], [1, "nah, shadow's two-handed"], [0, "right, forgot that"]],
  [[0, "how many kc you on now"], [1, "lost count after 200"], [2, "i'm on 47, be nice"]],
  [[0, "pet chance at 500 is like 1 in 300 isn't it"], [1, "something like that"], [2, "so i'm 900 dry, cool cool"]],
  [[0, "ok who's leading the way in"], [1, "{owner} is, we just follow"], [0, "lead on {owner}"]],
  [[0, "bring a death charge for wardens p3"], [1, "already on arceuus"], [2, "thrall up before the core too"]],
  [[0, "the nexus music goes hard ngl"], [1, "it's the only reason i raid"], [2, "that and the shadow"]],
  [[0, "zebak's blood clouds are the worst mechanic in the game"], [1, "worse than the boulders?"], [0, "boulders at least make a noise"]],
  [[0, "anyone check the invocation board or are we going in blind"], [1, "{owner} set it, trust the process"], [2, "famous last words"]],
];

/** The conversations used lately, so the same one isn't said twice running (in memory only, never saved). */
const recent = [];
const RECENT_KEEP = 12;

/**
 * A ToA conversation for `others` speakers besides the starter (1 or more): [{ who, text }], `who` -1 for the
 * starter or the index in `others`. Arguments about half the time (FIGHT_CHANCE).
 */
const FIGHT_CHANCE = 0.5;

function conversation(othersCount, owner = "you") {
  const pool = Math.random() < FIGHT_CHANCE ? FIGHTS : BANTER;
  const usable = pool.filter((convo) => !recent.includes(convo) && convo.every(([who]) => who <= othersCount));
  const list = usable.length ? usable : pool.filter((convo) => convo.every(([who]) => who <= othersCount));
  if (!list.length) return null;
  const convo = list[Math.floor(Math.random() * list.length)];
  recent.push(convo);
  if (recent.length > RECENT_KEEP) recent.shift();
  return convo.map(([who, text]) => ({ who: who - 1, text: text.replace(/\{owner\}/g, owner) }));
}

module.exports = { conversation, allowed, TOB_OR_NEX, FIGHTS, BANTER };
