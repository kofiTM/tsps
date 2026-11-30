"use strict";
// Which cast member a player means: a full name, part of one ("uncle"), its start ("sausage"),
// or a near miss, with digits read as letters ("will0w" is "willow").
const DIGIT_LETTERS = { 0: "o", 1: "l", 3: "e", 4: "a", 5: "s", 7: "t", 8: "b" };
const IGNORE = new Set(["all", "and", "any", "are", "big", "bro", "but", "can", "come", "cool", "dude", "for", "from", "get",
  "good", "got", "guys", "have", "hello", "help", "here", "hey", "how", "just", "like", "lol", "lord", "mate", "nice", "not",
  "now", "one", "out", "please", "real", "see", "sure", "that", "the", "them", "there", "they", "this", "too", "two", "want",
  "way", "what", "where", "who", "why", "with", "yeah", "yes", "you", "your"]);

const words = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
const asLetters = (word) => word.replace(/[0-9]/g, (digit) => DIGIT_LETTERS[digit] ?? "");

function forms(name) {
  const parts = words(name);
  const whole = parts.join("");
  return [...new Set([whole, asLetters(whole), ...parts, ...parts.map(asLetters)])].filter((form) => form.length >= 3);
}

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

function score(word, form) {
  if (word === form) return 3;
  if (word.length >= 4 && form.startsWith(word)) return 2;
  const typos = word.length >= 8 ? 2 : 1;
  if (word.length >= 5 && Math.abs(word.length - form.length) <= typos && editDistance(word, form) <= typos) return 1;
  return 0;
}

/** The entry (of `entries`, each with a name) that `text` names best, or null. */
function named(text, entries) {
  const said = words(text).filter((word) => word.length >= 3 && !IGNORE.has(word));
  let best = null;
  for (const entry of entries) {
    let points = 0;
    for (const form of forms(entry.name)) for (const word of said) points = Math.max(points, score(word, form));
    if (points > (best?.points ?? 0)) best = { entry, points };
  }
  return best?.entry ?? null;
}

module.exports = { named };
