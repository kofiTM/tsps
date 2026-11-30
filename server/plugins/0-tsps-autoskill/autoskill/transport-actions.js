"use strict";

// UI travel is described by its owning plugin, so planning and the menu use the same access/fare rules.
// No callbacks or teleports are invoked here: all progress uses the player's ordinary packets.
const TYPES = new Set(["charter_ships", "magic_carpets", "spirit_trees", "fairy_rings", "bill_teach"]);
const OPTIONS_EVENT = "travel:transport-options";
const SPIRIT_MENU_ATTRIBUTE = "spirit-trees:menu";
const CARPET_RIDE_ATTRIBUTE = "magic-carpets:ride";
const normalize = (text) => String(text ?? "").replace(/<[^>]*>/g, "").replace(/^\d+:\s*/, "").trim().toLowerCase();
const distance = (a, b) => a[2] === b[2] ? Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) : Infinity;
const tile = (location) => [location.getX(), location.getY(), location.getZ()];
const sameTile = (a, b) => Array.isArray(a) && Array.isArray(b) && distance(a, b) === 0;

function createTransportActions({ core, emit }) {
  let spawnSource = null;
  let traderOrigins = [];

  function origins() {
    const source = core.NpcSpawnDefinition?.all?.() ?? [];
    if (source === spawnSource) return traderOrigins;
    spawnSource = source;
    traderOrigins = [];
    const names = new Map();
    const traderName = (id, visited = new Set()) => {
      if (names.has(id)) return names.get(id);
      if (visited.has(id) || id < 0) return "";
      visited.add(id);
      const name = core.NpcDefinition?.forId?.(id)?.getName?.() ?? "";
      if (/^trader (crewmember|stan)$/i.test(name)) return name;
      // Sailing's spawn ids can be nameless multi-NPCs. The live interaction resolves the
      // player's variant; planning needs the stable spawn tile and a real trader name.
      for (const variant of core.CacheDefinitions?.getNpc?.(id)?.transforms ?? []) {
        if (!Number.isInteger(variant) || variant < 0) continue;
        const found = traderName(variant, visited);
        if (found) return found;
      }
      return "";
    };
    for (const spawn of source) {
      const id = spawn.getId();
      if (!names.has(id)) names.set(id, traderName(id));
      const name = names.get(id);
      if (!name) continue;
      const location = spawn.getPosition?.() ?? spawn.getLocation?.();
      if (location) traderOrigins.push({ id, name, from: tile(location) });
    }
    return traderOrigins;
  }

  function query(player, type, options = {}) {
    const request = { player, type, allowWilderness: options.allowWilderness === true, transport: options.transport ?? null, options: [], origins: type === "charter_ships" ? origins() : [] };
    emit(OPTIONS_EVENT, request);
    return request.options.filter((edge) => edge.action?.provider === type
      && edge.from?.length === 3 && edge.to?.length === 3);
  }

  function extraEdges(player, options = {}) {
    const area = Object.hasOwn(options, "area") ? options.area : player.getPrivateArea?.();
    if (area) return [];
    return [...TYPES].flatMap((type) => query(player, type, options));
  }

  // These imported rows describe retail shortcuts/landings that the local content does not offer.
  // Replaced only for assisted Slayer travel; ordinary manual/legacy route consumers keep their data.
  const billGangplanks = new Set(["GANGPLANK_19", "GANGPLANK_20", "GANGPLANK_21", "GANGPLANK_22"]
    .map((name) => core.ObjectIdentifiers?.[name]).filter(Number.isInteger));
  const supports = (transport) => TYPES.has(transport?.type)
    || (transport?.type === "ships" && normalize(transport.menu) === "travel bill teach")
    || (transport?.type === "transports" && normalize(transport.menu) === "cross gangplank" && billGangplanks.has(transport.id));

  function check(player, transport, options = {}) {
    if (!supports(transport)) return { ok: false, reason: "This is not an assisted travel menu." };
    if (player.getPrivateArea?.()) return { ok: false, reason: "Leave the instance before using this travel network." };
    const wanted = transport.action;
    const candidates = query(player, transport.type, { ...options, transport }).filter((edge) => {
      if (wanted) return edge.action.key === wanted.key && sameTile(edge.from, transport.from);
      // Imported rows identify a destination by its label. A missing label must match its actual landing.
      return distance(edge.from, transport.from) <= 12
        && (transport.info ? normalize(edge.info) === normalize(transport.info) : distance(edge.to, transport.to) <= 12);
    }).sort((a, b) => distance(a.from, transport.from) - distance(b.from, transport.from));
    return candidates[0] ? { ok: true, transport: candidates[0] }
      : { ok: false, reason: "That destination is unavailable, or its travel requirements or fare are not met." };
  }

  /** One tick after the initial ordinary object/NPC click, then once per tick until complete. */
  function advance(job, transport, state) {
    if (job.stopped()) return "stopped";
    const { player } = job;
    const action = transport.action;
    if (!action || !supports(transport)) return "blocked";
    const here = tile(player.getLocation());
    const locked = player.getMovementQueue?.()?.isMovementBlocked?.() === true;
    if (sameTile(here, transport.to) && !locked
      && !(action.provider === "fairy_rings" && player.getPacketSender().getVarbit(action.busyVarbit))
      && !(action.provider === "magic_carpets" && player.getAttribute?.(CARPET_RIDE_ATTRIBUTE))) return "arrived";

    const prompt = core.MultiChatboxPrompt?.getPending?.(player);
    const choosePrompt = (label) => {
      const index = prompt.options.findIndex((option) => normalize(option) === normalize(label));
      if (index < 0) return "blocked";
      const signature = `${prompt.title}|${prompt.options.join("|")}|${index}`;
      if (state.prompt !== signature) {
        job.send({ type: "dialogue_continue", widgetId: core.MultiChatboxPrompt.OPTIONS_WIDGET_ID, childIndex: index + 1 });
        state.prompt = signature;
      }
      return "pending";
    };
    if (prompt) {
      // Only provider-specific titles are recognized. Never accept unrelated Yes or Wilderness warnings.
      if (/wilderness/i.test(prompt.title) || prompt.options.some((option) => /wilderness/i.test(option))) return "blocked";
      if (action.provider === "magic_carpets") {
        const title = action.fare ? `Carpet rides cost ${action.fare} coins.` : "Carpet rides are free!";
        return prompt.title === title ? choosePrompt(action.label) : "blocked";
      }
      if (action.provider === "charter_ships") {
        const title = `Sail to ${action.label} for ${action.fare.toLocaleString("en-US")} coins?`;
        return prompt.title === title ? choosePrompt("Yes.") : "blocked";
      }
      if (action.provider === "bill_teach" && action.dialogue && state.billStarted
        && normalize(prompt.title) === "select an option"
        && prompt.options.every((option) => action.dialogue.options.some((allowed) => normalize(option) === normalize(allowed)))) {
        return choosePrompt(action.dialogue.choice);
      }
      return "blocked";
    }

    const open = player.getInterfaceId?.() ?? -1;
    if (action.provider === "fairy_rings" && open === action.interfaceId) {
      if (distance(here, action.origin) > 3) return "blocked";
      const sender = player.getPacketSender();
      const pending = state.dialPending;
      if (pending) {
        const current = sender.getVarbit(action.dialVarbits[pending.dial]) & 3;
        if (current === pending.before) return "pending"; // The ordinary widget packet is still queued.
        if (current !== pending.after) return "blocked";
        state.dialPending = null;
      }
      for (let dial = 0; dial < action.dialValues.length; dial++) {
        const current = sender.getVarbit(action.dialVarbits[dial]) & 3;
        const target = action.dialValues[dial];
        if (current === target) continue;
        const step = ((target - current + 4) & 3) === 3 ? -1 : 1;
        const childId = action.dialButtons[dial][step === 1 ? 0 : 1];
        job.send({ type: "widget_action", widgetId: (action.interfaceId << 16) | childId,
          groupId: action.interfaceId, childId, buttonNum: 1 });
        state.dialPending = { dial, before: current, after: (current + step + 4) & 3 };
        return "pending";
      }
      if (!state.menuChosen) {
        job.send({ type: "widget_action", widgetId: action.confirmWidget, groupId: action.interfaceId,
          childId: action.confirmWidget & 0xffff, buttonNum: 1 });
        state.menuChosen = true;
      }
      return "pending";
    }
    if (action.provider === "charter_ships" && open === action.interfaceId) {
      if (!state.menuChosen) {
        if (!Number.isInteger(action.widgetId) || action.widgetId < 0) return "blocked";
        job.send({ type: "widget_action", widgetId: action.widgetId, groupId: action.widgetId >>> 16,
          childId: action.widgetId & 0xffff, buttonNum: 1, slot: action.slot, itemId: -1 });
        state.menuChosen = true;
      }
      return "pending";
    }
    if (action.provider === "spirit_trees" && open === action.interfaceId) {
      const menu = player.getAttribute?.(SPIRIT_MENU_ATTRIBUTE);
      const choice = menu?.choices?.[action.slot];
      if (menu?.from !== action.originName || choice?.tree?.name !== action.label || !sameTile(choice.to, transport.to)) return "blocked";
      if (!state.menuChosen) {
        job.send({ type: "dialogue_continue", widgetId: action.widgetId, childIndex: action.slot });
        state.menuChosen = true;
      }
      return "pending";
    }
    // A provider can reject travel with a dialogue; it is never automatically clicked away.
    if (action.provider === "bill_teach" && action.dialogue) {
      const manager = player.getDialogueManager?.();
      const current = manager?.getCurrent?.();
      const dialogue = action.dialogue;
      const line = (text) => normalize(String(text ?? "").replace(/<br\s*\/?>/gi, " "))
        .replace(/\[lad\/lass\/kid\]|\b(?:lad|lass|kid)\b/g, "{address}").replace(/\s+/g, " ");
      if (open > 0) return "blocked";
      if (core.OptionDialogue && current instanceof core.OptionDialogue) {
        if (!state.billStarted) return "blocked";
        const options = current.getOptions();
        const index = options.findIndex((option) => normalize(option) === normalize(dialogue.choice));
        if (index < 0 || options.some((option) => !dialogue.options.some((allowed) => normalize(option) === normalize(allowed)))) return "blocked";
        if (state.dialogueEntry !== current) {
          job.send({ type: "dialogue_continue", widgetId: core.OptionDialogue.OPTIONS_WIDGET_ID, childIndex: index + 1 });
          state.dialogueEntry = current;
        }
        return "pending";
      }
      const npcLine = core.NpcDialogue && current instanceof core.NpcDialogue;
      const playerLine = core.PlayerDialogue && current instanceof core.PlayerDialogue;
      if (npcLine || playerLine) {
        if (npcLine && current.getNpcId() !== transport.id) return "blocked";
        const text = line(current.getText());
        const intro = npcLine && text === line(dialogue.intro);
        const reward = (npcLine ? dialogue.rewardNpc : dialogue.rewardPlayer)?.some((allowed) => text === line(allowed));
        const allowed = (npcLine ? dialogue.npc : dialogue.player).some((value) => text === line(value));
        if (!intro && !reward && !(state.billStarted && allowed)) return "blocked";
        if (intro) state.billStarted = true;
        if (reward) state.billReward = true;
        if (state.dialogueEntry !== current) {
          const groupId = player.getPacketSender().getChatboxGroupId();
          if (!(groupId > 0)) return "blocked";
          job.send({ type: "dialogue_continue", widgetId: groupId << 16, childIndex: -1 });
          state.dialogueEntry = current;
        }
        return "pending";
      }
      // A native timed action owns its own continuation. Wait only after recognizing this
      // Bill chain, and never send Continue to a timer or to an unrelated action.
      if ((state.billStarted || state.billReward) && core.ActionDialogue && current instanceof core.ActionDialogue
        && current.isSelfAdvancing()) return "pending";
      if (manager?.isActive?.()) return "blocked";
      // Bill first pays unclaimed quest gold through the normal transcript. Talk to him again
      // on a fresh route leg once that branch has finished; it is not the ferry landing.
      if (state.billReward && player.getPacketSender().getVarbit(dialogue.rewardVarbit)) return "replan";
    }
    if (open > 0 || player.getDialogueManager?.()?.isActive?.()) return "blocked";
    return "pending";
  }

  return { extraEdges, supports, check, advance };
}

module.exports = { createTransportActions };
