"use strict";
// The cast's voice when a real player talks to them: the local model (`generate`, the body's: tsps's Ollama provider
// at OLLAMA_URL), in character: who they are, what they're doing where, their levels and goal, and how players type
// in OSRS public chat. Only when spoken to: one answer at a time each, a few a minute in all (settings.voice), and
// null when the model isn't there, is busy or says something no player would, so the chat's own lines answer instead.

const STYLE = [
  "You type in OSRS public chat like a real player: lowercase, short (usually 2 to 8 words), casual, typos are fine.",
  "Now and then the game's slang where a player would use it, most lines without: lvl, xp, gp, k, m, ty, np, gl, lol, idk, tbh.",
  "Reply with only the message you type: no name in front, no quotes, no emojis, no full stop at the end, never starting with / or ::, one line.",
  "Answer what they said and nothing more, never what you've said already; bring up your goal, your levels or your bank only if it fits.",
  "Never make up a price, a place or a fact you're not sure of: say idk, no clue, or check the ge.",
  "You are a person playing the game; if someone asks if you're a bot, laugh it off as any player would.",
  "Talk the way players do: honest, a bit dry, sometimes funny, never helpful like an assistant.",
  "If you don't know something, say so like a player would (idk lol, no clue, never done that).",
].join(" ");

/** `describe(entry)`: { place, doing, combat, levels: { skill: level }, goal, temper } for the prompt. `facts(text)`:
 *  what's true about what they were asked (["Abyssal whip 1.4m"]: the GE's prices of the items named).
 *  `generate({ system, prompt, tools, options })`: the model's answer ({ text }), or null for no model. */
function createVoice({ settings, describe, facts = () => [], generate, model = null }) {
  const config = { enabled: true, perMinute: 12, memory: 6, ...(settings.voice ?? {}) };
  if (config.enabled === false || typeof generate !== "function") return { available: false, reply: async () => null };
  const busy = new Set();
  const recent = [];
  const memory = new Map(); // member name -> [{ who, text }]: their last lines with real players

  /** Their answer as one chat line: the first line, no name, quotes, emojis or a full stop, at most 80 characters,
   *  or null for nothing a player would type (a command or clan chat line starting with / or ::, an assistant). */
  function clean(text, name) {
    let line = String(text ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? "";
    line = line.replace(new RegExp(`^(${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|you|me)\\s*:\\s*`, "i"), "");
    line = line.replace(/^["'`]+|["'`]+$/g, "").replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "").replace(/\.$/, "").trim();
    if (!line || line.length > 80 || /^[/:]/.test(line) || /\b(as an ai|language model|assistant)\b/i.test(line)) return null;
    return line.charAt(0).toLowerCase() + line.slice(1);
  }

  async function reply(entry, player, text) {
    const name = entry.member.name;
    const now = Date.now();
    while (recent.length > 0 && now - recent[0] > 60000) recent.shift();
    if (busy.has(name) || recent.length >= config.perMinute) return null;
    busy.add(name);
    recent.push(now);
    try {
      const who = describe(entry);
      const levels = Object.entries(who.levels ?? {}).map(([skill, level]) => `${level} ${skill}`).join(", ");
      const known = facts(text) ?? [];
      const system = [
        `You are ${name}, playing Old School RuneScape right now: ${who.doing} at ${who.place}.`,
        `Combat ${who.combat}${levels ? `; ${levels}` : ""}.${who.goal ? ` You're going for ${who.goal}.` : ""}${who.temper ? ` ${who.temper}` : ""}`,
        known.length > 0 ? `GE prices right now, if it comes up: ${known.join(", ")}.` : "",
        STYLE,
      ].filter(Boolean).join(" ");
      const said = memory.get(name) ?? [];
      const playerName = player.getUsername?.() ?? "someone";
      // Their talk so far, then what was just said to them, quoted: a transcript ending in "name:" has the model
      // carry on with slash commands ("/np", "/kill").
      const history = said.map((line) => `${line.who === name ? "you" : line.who}: ${line.text}`).join("\n");
      const result = await generate({
        system,
        prompt: `${history ? `Chat so far:\n${history}\n\n` : ""}${playerName} says to you in public chat: "${text}"\nYour reply:`,
        tools: [],
        options: { think: false, keep_alive: "15m", options: { temperature: 0.9, num_predict: 40 } },
      });
      const line = clean(result?.text, name);
      // Server custom (kofi, 2026-11-24): why the model's answer wasn't used, in the server log.
      if (!line) console.warn(`[living voice] ${name}: no usable line from the model: ${JSON.stringify(String(result?.text ?? "").slice(0, 120))}`);
      if (line) memory.set(name, [...said, { who: playerName, text }, { who: name, text: line }].slice(-config.memory));
      return line;
    } catch (error) {
      console.warn(`[living voice] ${name}: the model failed: ${error?.name ?? ""} ${String(error?.message ?? error).slice(0, 160)}`);
      return null;
    } finally {
      busy.delete(name);
    }
  }

  return { available: true, model, reply };
}

module.exports = { createVoice };
