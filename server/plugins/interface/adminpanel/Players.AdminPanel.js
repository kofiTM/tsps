/**
 * Players tab: everyone online. Selecting one shows their rank and where they are; Edit player
 * makes them the window's target, Go to and Bring here move the admin or them.
 */
const RANK_NAMES = ["Player", "Moderator", "Admin", "Owner", "Developer"];

function rankName(player) {
  return RANK_NAMES[player?.getRights?.()?.getId?.() ?? 0] ?? "Player";
}

function online(core) {
  const players = [];
  core.World.getPlayers().forEach((player) => { if (player) players.push(player); });
  return players;
}

const nameOf = (player) => player.getDisplayName?.() ?? player.getUsername?.() ?? "player";

/** The online player with this name, else the only one whose name starts with it. */
function findOnline(core, name) {
  const wanted = String(name ?? "").trim().toLowerCase();
  if (!wanted) return null;
  const players = online(core);
  const named = (player) => [player.getUsername?.(), player.getDisplayName?.()].filter(Boolean).map((text) => text.toLowerCase());
  const exact = players.find((player) => named(player).includes(wanted));
  if (exact) return exact;
  const partial = players.filter((player) => named(player).some((text) => text.startsWith(wanted)));
  return partial.length === 1 ? partial[0] : null;
}

function goTo(context, player) {
  context.admin.moveTo(player.getLocation().clone());
  context.say(`Teleported to ${nameOf(player)}.`);
}

function bringHere(context, player) {
  if (!context.canEdit(player)) {
    context.say(`You can't move ${nameOf(player)}: their rank is not below yours.`);
    return;
  }
  player.moveTo(context.admin.getLocation().clone());
  if (player !== context.admin) player.sendMessage(`${nameOf(context.admin)} brought you to them.`);
  context.say(`Brought ${nameOf(player)} to you.`);
}

function rows(context) {
  const { core, admin, state } = context;
  return online(core)
    .sort((a, b) => (a === admin ? -1 : b === admin ? 1 : nameOf(a).localeCompare(nameOf(b))))
    .map((player, index) => {
      const location = player.getLocation();
      const bot = player.isPlayerBot?.() ? " (bot)" : "";
      return {
        id: index + 1, name: nameOf(player), detail: `${player === state.target ? " (selected)" : ""}${bot}`,
        terms: player.getUsername?.() ?? "",
        panel: {
          title: nameOf(player), subtitle: `Rank: ${rankName(player)}${bot}`,
          info: `${location.getX()}, ${location.getY()}, ${location.getZ()}`,
          description: `Combat level ${player.getSkillManager?.()?.getCombatLevel?.() ?? "?"}.`,
        },
        actions: [
          { label: "Edit player", run: (ctx) => { if (ctx.setTarget(player)) ctx.refresh(); } },
          { label: "Go to", run: (ctx) => goTo(ctx, player) },
          { label: "Bring here", run: (ctx) => bringHere(ctx, player) },
        ],
      };
    });
}

const VIEW = { key: "players", layout: "list", tab: 0, rows };

module.exports = { VIEW, RANK_NAMES, rankName, findOnline, online, nameOf };
