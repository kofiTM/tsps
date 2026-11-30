/**
 * Teleports tab: the server's ::teleports destinations as the "Server destinations" section, grouped
 * by their ::teleports tab. The client adds the rest of the list itself (spellbooks, jewellery,
 * items, diaries, fairy rings, spirit trees... from its bundled Shortest Path data) and sends
 * those as "teleport-to". Sections open and close. Clicking a
 * destination moves the target there at once, with no requirements; a search looks inside
 * closed sections too. Enter coordinates takes "x y [z]".
 */

/** The destinations from TeleportInterface ("teleports:admin-catalog"), asked once. */
let catalog = null;

function destinations(context) {
  if (catalog) return catalog;
  const request = { entries: null };
  context.api.emitCustomEvent("teleports:admin-catalog", request);
  // The server's own list is one section; the client adds the rest (spellbooks, jewellery, fairy rings...).
  const entries = (request.entries ?? []).map((entry) => ({ ...entry, group: entry.source, source: "Server destinations" }));
  if (Array.isArray(request.entries)) catalog = entries;
  return entries;
}

function teleport(context, entry) {
  if (!context.canEdit(context.target)) {
    context.say(`You can't move ${context.targetName}: their rank is not below yours.`);
    return;
  }
  const request = { player: context.target, key: entry.key, moved: false, reason: null };
  context.api.emitCustomEvent("teleports:admin-teleport", request);
  if (!request.moved) {
    context.say(request.reason ?? `${entry.name} isn't available right now.`);
    return;
  }
  context.say(`Teleported ${context.targetName} to ${request.tile.join(", ")}.`);
}

/**
 * Sections, each opening on its own [+] row; a section's own groups (Amulet of glory,
 * Standard spellbook) are sub-sections inside it. Rows carry `depth` for the indent and `open`
 * for the box; rows under a closed section are `searchOnly`.
 */
function rows(context) {
  const { expanded } = context.state;
  const sections = new Map();
  for (const entry of destinations(context)) {
    if (!sections.has(entry.source)) sections.set(entry.source, new Map());
    const groups = sections.get(entry.source);
    const group = entry.group ?? "";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(entry);
  }
  const result = [];
  let id = 1;
  for (const [source, groups] of sections) {
    const sectionKey = `teleports:${source}`;
    const sectionOpen = expanded.has(sectionKey);
    const count = [...groups.values()].reduce((sum, entries) => sum + entries.length, 0);
    result.push({ id: id++, name: source, detail: ` (${count})`, depth: 0, open: sectionOpen, toggle: sectionKey });
    for (const [group, entries] of groups) {
      const groupKey = `${sectionKey}:${group}`;
      const groupOpen = !group || expanded.has(groupKey);
      if (group) {
        result.push({ id: id++, name: group, depth: 1, open: groupOpen, toggle: groupKey, searchOnly: sectionOpen ? undefined : true });
      }
      for (const entry of entries) {
        result.push({
          id: id++, name: entry.name, depth: group ? 2 : 1, icon: entry.icon >= 0 ? entry.icon : undefined,
          terms: `${source} ${group} ${entry.terms ?? ""}`, searchOnly: sectionOpen && groupOpen ? undefined : true,
          select: (ctx) => teleport(ctx, entry),
        });
      }
    }
  }
  return result;
}

/** "3213 3424", "3213,3424,0" or "3213 3424 1". */
function parseCoordinates(text) {
  const numbers = String(text).split(/[\s,]+/).filter(Boolean).map(Number);
  if (numbers.length < 2 || numbers.length > 3 || numbers.some((value) => !Number.isInteger(value))) return null;
  const [x, y, z = 0] = numbers;
  if (x < 0 || y < 0 || x > 16383 || y > 16383 || z < 0 || z > 3) return null;
  return [x, y, z];
}

/** One of the client's own destinations (its Shortest Path lists): any tile on the map, like Enter coordinates. */
function teleportTo(context, tile, name) {
  const [x, y, z] = tile;
  if (!parseCoordinates(`${x} ${y} ${z}`)) return;
  if (!context.canEdit(context.target)) {
    context.say(`You can't move ${context.targetName}: their rank is not below yours.`);
    return;
  }
  context.target.moveTo(new context.core.Location(x, y, z));
  context.say(`Teleported ${context.targetName} to ${name ? `${name} (${x}, ${y}, ${z})` : `${x}, ${y}, ${z}`}.`);
}

function enterCoordinates(context) {
  context.askText("Enter coordinates: x y [z]", (text) => {
    const tile = parseCoordinates(text);
    if (!tile) {
      context.say("Coordinates are x y [z], for example 3213 3424 0.");
      return;
    }
    teleportTo(context, tile, "");
  });
}

const VIEW = {
  key: "teleports", layout: "tree", tab: 1, rows,
  topHint: () => "Click a destination to teleport",
  wide: () => ({ at: "bottom", label: "Enter coordinates", run: enterCoordinates }),
};

module.exports = { VIEW, parseCoordinates, teleportTo, _reset: () => { catalog = null; } };
