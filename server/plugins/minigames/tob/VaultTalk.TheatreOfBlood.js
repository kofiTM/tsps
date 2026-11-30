"use strict";

/**
 * Server custom: what the Theatre bots say about each thing a vault chest can hold (kofi: react to whatever
 * loot they get, some quotes for each). One entry per item of the Monumental chest's common table, the elite
 * clue and Lil' Zik (Rewards.TheatreOfBlood, Wiki), matched on the item's name. `own` is said by whoever got
 * it, `king` by King of TOB when it's his (kofi: his own lines), `seen` by a teammate - {name} the one who
 * got it, {item} the item, {amount} how many, {herb} a herb's short name.
 * A chest is talked about by its best item (featured): the pet, then the clue, then the most valuable stack.
 */

const ITEM_TALK = [
  { test: /lil' zik/i, pet: true,
    own: ["LIL' ZIK?!?! A PET!!!", "NO WAY. I GOT LIL' ZIK", "a pet. A PET. i'm crying", "lil' zik is following me... it's real"],
    king: ["a royal heir! lil' zik joins the court", "lil' zik! the crown has a prince", "a tiny verzik bows to the king at last"],
    seen: ["{name} GOT THE PET!!! HUGE GZ", "LIL' ZIK FOR {name}!!! no way", "{name} pet gz!!! that's 1 in 650", "omg {name} has a tiny verzik now"] },
  { test: /clue scroll/i,
    own: ["elite clue, nice", "ooh, an elite clue", "clue scroll (elite)! another adventure", "elite clue. maybe a mega rare in there"],
    king: ["an elite clue. a quest worthy of a king", "a royal scroll. the court will solve it", "elite clue. the treasure hunt begins"],
    seen: ["{name} with the elite clue, nice", "clue gz {name}", "{name} go do that clue, could be 3rd age", "elite clue for {name}, decent"] },
  { test: /vial of blood/i,
    own: ["{amount} vials of blood, the scythe's fuel", "vials of blood. enough to charge a scythe for a bit", "blood vials, they sell well", "{amount} vials, nice little earner"],
    king: ["{amount} vials of blood for the royal scythe", "blood vials. the crown's scythe drinks well tonight", "vials of blood. tribute fit for a king"],
    seen: ["{name} with the vials, solid", "vials of blood are decent money {name}", "{name} has scythe fuel now", "nice vials {name}"] },
  { test: /death rune/i,
    own: ["{amount} death runes", "death runes, the barrage fund", "deaths. at least i'll barrage for free", "more death runes for the pile"],
    king: ["{amount} death runes for the royal barrages", "death runes. the king's spellbook thanks you", "deaths. the court will freeze many crabs"],
    seen: ["{name} got runes again lol", "{name} with the death runes, barrage time", "rune gang {name}", "deaths for {name}, could be worse"] },
  { test: /blood rune/i,
    own: ["blood runes, fitting for this place", "{amount} blood runes. very on theme", "bloods, i'll take it", "blood runes from the blood theatre"],
    king: ["blood runes from my own theatre. how fitting", "{amount} blood runes. the throne approves", "bloods for the treasury"],
    seen: ["{name} got blood runes from a blood raid", "bloods for {name}, on theme", "{name} the rune collector", "solid bloods {name}"] },
  { test: /swamp tar/i,
    own: ["swamp tar. {amount} of it. why", "swamp tar? verzik keeps the strangest things", "{amount} swamp tar, what do i even do with this", "tar. great. sticky"],
    king: ["swamp tar. even a king gets tribute he can't use", "{amount} swamp tar. the royal chef will figure it out", "tar. the treasury is not amused"],
    seen: ["{name} got swamp tar lmao", "swamp tar for {name}, hunter time", "{name} what are you going to do with all that tar", "f for {name}'s swamp tar"] },
  { test: /\bcoal\b/i,
    own: ["coal. {amount} coal", "a bag of coal, merry christmas to me", "coal, the smithing dream", "{amount} coal, my forge thanks verzik"],
    king: ["coal. the royal forge stays warm", "{amount} coal. a king's smithy needs fuel", "coal for the crown. humble but useful"],
    seen: ["{name} got coal lol", "{name} has been naughty, coal", "coal for {name}, smithing time", "{name} the coal miner"] },
  { test: /gold ore/i,
    own: ["gold ore, shiny at least", "{amount} gold ore, goldsmith gauntlets on", "gold ore. not a purple but it's gold", "gold, sort of"],
    king: ["gold ore. a king's colour", "{amount} gold ore for the royal crown", "gold. the crown approves"],
    seen: ["{name} struck gold, almost", "gold ore for {name}", "{name} with the gold, fancy", "shiny ore {name}"] },
  { test: /molten glass/i,
    own: ["molten glass, crafting xp incoming", "{amount} molten glass. orbs anyone?", "glass. verzik's into crafting", "molten glass, fragile like my rng"],
    king: ["molten glass for the palace windows", "{amount} molten glass. the castle needs new windows", "glass. the court will craft"],
    seen: ["{name} got glass, crafting time", "{name} with the molten glass", "glass for {name}, careful with it", "{name} go make some orbs"] },
  { test: /adamantite ore/i,
    own: ["adamantite ore, decent", "{amount} addy ore", "addy ore, smithing it is", "adamantite. green and mean"],
    king: ["adamantite ore for the royal guard", "{amount} addy ore. the armoury grows", "addy. the smiths will be busy"],
    seen: ["{name} with the addy ore", "addy for {name}, not bad", "{name} the miner", "decent ore {name}"] },
  { test: /runite ore/i,
    own: ["runite ore! decent money", "{amount} rune ore, nice", "runite, the good ore", "rune ore. i'll take that all day"],
    king: ["runite ore. the royal armoury grows", "{amount} rune ore for the king's smiths", "runite. a worthy tribute"],
    seen: ["{name} got rune ore, nice", "runite for {name}, solid", "{name} with the good ore", "nice rune ore {name}"] },
  { test: /wine of zamorak/i,
    own: ["wine of zamorak, cheers", "{amount} wines of zamorak. who's thirsty", "zammy wine, ranging potions here i come", "wine. after that raid i need it"],
    king: ["wine of zamorak. a toast to my court", "{amount} wines. the royal cellar is full", "zammy wine. drinks on the king tonight"],
    seen: ["{name} got the wine, cheers", "drinks on {name}", "{name} with the zammy wine", "pour one out {name}"] },
  { test: /potato cactus/i,
    own: ["potato cactus. it's prickly", "{amount} potato cactus, magic potions", "potato cactus, the weirdest drop", "cacti. sure, why not"],
    king: ["potato cactus. the royal gardener is confused", "{amount} potato cactus. a strange tribute", "cacti. the throne accepts all offerings"],
    seen: ["{name} got potato cactus lol", "cactus for {name}, prickly", "{name} with the potatoes", "magic pots for {name}"] },
  { test: /grimy (ranarr|torstol|snapdragon)/i,
    own: ["grimy {herb}! the good herbs", "{amount} {herb}, nice", "{herb}, herblore money", "good herbs, i'll take {herb}"],
    king: ["{herb}. the royal apothecary rejoices", "{amount} {herb}. the finest herbs for the crown", "{herb}. potions fit for a king"],
    seen: ["{name} with the {herb}, nice herbs", "good herbs {name}", "{herb} for {name}, solid", "{name} the herb farmer"] },
  { test: /grimy/i,
    own: ["grimy {herb}. the usual", "{amount} {herb}, herblore it is", "herbs again", "{herb}. clean them later"],
    king: ["{herb}. the royal herbalist has work", "{amount} {herb}. tribute from the garden", "{herb} again. the court's potions stay full"],
    seen: ["{name} got herbs again", "{herb} for {name}", "herb gang {name}", "{name} with the {herb}"] },
  { test: /battlestaff/i,
    own: ["{amount} battlestaves, orb time", "battlestaffs, a little profit", "battlestaves. crafting money", "staves. not the sanguinesti, but staves"],
    king: ["battlestaves for the royal mages", "{amount} battlestaves. the court's mages thank verzik", "staves. not a sanguinesti, but the court will use them"],
    seen: ["{name} got battlestaves", "{name} with the staves, almost a sang", "staffs for {name}", "nice staves {name}"] },
  { test: /rune (battleaxe|platebody|chainbody)/i,
    own: ["{amount} x {item}, alch time", "rune gear, high alch it is", "{item}. very 2007", "rune armour from verzik, she's out of style"],
    king: ["{item}. the royal guard is very retro", "{amount} x {item}. the treasury will alch them", "rune gear. verzik's taste in armour is ancient"],
    seen: ["{name} got rune gear lol", "{name} is going to alch those", "{item} for {name}, very retro", "{name} with the rune, nice alch"] },
  { test: /magic seed|yew seed|palm tree seed|mahogany seed/i,
    own: ["{amount} {item}s, farming time", "seeds! {item}s", "{item}s, plant them and wait", "seeds. verzik's a gardener"],
    king: ["{item}s for the royal gardens", "{amount} {item}s. the palace grounds will flourish", "seeds. even a king must plant"],
    seen: ["{name} got seeds, farming time", "{item}s for {name}", "{name} the farmer", "{name} with the seeds, nice"] },
];

/** The entry for an item name, if there is one. */
function talkFor(name) {
  return ITEM_TALK.find((entry) => entry.test.test(name ?? "")) ?? null;
}

/**
 * A chest's best item to talk about: `loot` = [{ id, amount }], `nameOf(id)`, `valueOf(id)` (GE value each).
 * The pet first, then the clue, then the stack worth most. Null if nothing in it has lines.
 */
function featured(loot, nameOf, valueOf) {
  const items = loot.map((entry) => ({ ...entry, name: nameOf(entry.id), talk: talkFor(nameOf(entry.id)) })).filter((item) => item.talk);
  if (!items.length) return null;
  const rank = (item) => (item.talk.pet ? 3 : /clue scroll/i.test(item.name) ? 2 : 1);
  return items.sort((a, b) => rank(b) - rank(a) || valueOf(b.id) * b.amount - valueOf(a.id) * a.amount)[0];
}

/** A line about `item` (from featured) with its blanks filled; `who` fills {name}. */
function line(text, item, who = "") {
  const name = item.name.toLowerCase();
  const herb = name.replace(/^grimy /, "").replace(/ leaf$/, "").replace(/ weed$/, "");
  return text.replace(/\{name\}/g, who).replace(/\{item\}/g, name).replace(/\{herb\}/g, herb)
    .replace(/\{amount\}/g, item.amount.toLocaleString("en-US"));
}

module.exports = { ITEM_TALK, talkFor, featured, line };
