"use strict";
/**
 * Auto-skill's desktop notifications (Luka 11-12: "When the user finishes a run and is back at the bank after auto
 * skill - show a windows notification / mac notification so that i can act and bank. Same for low hp / no food left /
 * botting quit."). The server only says what happened: a plugin message on CHANNEL to the player's client, whose
 * Desktop Notifications plugin (client/game/plugins/tspsdesktopnotify) hands it to the TSPS app, which shows it as a
 * Windows or macOS notification while the game's window isn't in front. Its switch in the client's plugin list turns
 * them off.
 *
 * Each kind of event is sent at most once in its cooldown, so a fight that keeps a player low says so once a minute,
 * not every tick.
 */
const CHANNEL = "autoskill:notify";
// The least time between two notifications of a kind, in milliseconds.
const COOLDOWN_MS = { bank: 5_000, lowhp: 60_000, nofood: 30_000, stopped: 2_000 };

/** `log`: told each one sent (auto-skill's verbose log). */
function createNotifier({ core, log = () => {} }) {
  const last = new WeakMap();
  const encode = typeof core?.encodePluginMessage === "function" ? core.encodePluginMessage : null;
  const real = (player) => player != null && player.isPlayerBot?.() !== true && player.isRegistered?.() !== false;

  /** Sends `kind` ("bank", "lowhp", "nofood", "stopped"), with its title and text, unless one went out just before. */
  function notify(player, kind, title, body) {
    if (!encode || !real(player)) return false;
    const now = Date.now();
    const sent = last.get(player) ?? {};
    if (now - (sent[kind] ?? -Infinity) < (COOLDOWN_MS[kind] ?? 0)) return false;
    try {
      player.getSession().sendClientPacket(encode(CHANNEL, { kind, title: String(title), body: String(body ?? "") }));
    } catch {
      return false;
    }
    last.set(player, { ...sent, [kind]: now });
    log(`${player.getUsername?.()} notified (${kind}): ${title}. ${body}`);
    return true;
  }

  return { notify, available: Boolean(encode) };
}

module.exports = { createNotifier, CHANNEL, COOLDOWN_MS };
