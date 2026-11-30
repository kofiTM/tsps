/**
 * Developer commands for TzKal-Zuk Unchained.
 *  ::zuk [bots]      the fight: you and `bots` helper bots (0-4, default 3), cutscene first.
 *  ::zukscene [bots] the cutscene only; Zuk stays idle after it (::zukend to leave).
 *  ::zukskip         skips the cutscene that's playing.
 *  ::zukend          ends the fight, everyone out, no loot.
 *  ::zukphase <n>    (fighting) his hitpoints to the start of phase n (2-4).
 *  ::zukshot <n>     holds your camera on the intro's nth camera shot (cuts and pans), for tuning.
 *  ::zukcam          resets your camera.
 *  ::zukreload       reads data/zuk.json again (::zuk and ::zukscene do it anyway).
 */
const Common = require("./Common.Zuk");
const Arena = require("./Arena.Zuk");
const Cutscene = require("./Cutscene.Zuk");
const { ZukFight } = require("./Fight.Zuk");

const MAX_BOTS = 4;
const DEFAULT_BOTS = 3;

function start(event, sceneOnly) {
  const { player } = event;
  if (Arena.arenaOf(player)) { player.sendMessage("You're already in a Zuk arena. ::zukend first."); return true; }
  if (player.getArea?.() && player.getArea().zukArena !== true && player.getPrivateArea?.()) {
    player.sendMessage("Leave the instance you're in first.");
    return true;
  }
  Common.reload();
  const asked = Number((event.parts ?? [])[1]);
  const botCount = Number.isInteger(asked) ? Math.max(0, Math.min(MAX_BOTS, asked)) : DEFAULT_BOTS;
  const area = Arena.open(player);
  new ZukFight(area, player, { sceneOnly, botCount }).open();
  player.sendMessage(`TzKal-Zuk Unchained${sceneOnly ? " (cutscene only)" : ""} with ${botCount} bot${botCount === 1 ? "" : "s"}. ::zukskip skips the cutscene.`);
  return true;
}

const zuk = (event) => start(event, false);
const zukscene = (event) => start(event, true);

function fightOf(player) {
  const fight = Arena.arenaOf(player)?.fight;
  if (!fight || fight.stopped) player.sendMessage("No Zuk fight here: ::zuk first.");
  return fight && !fight.stopped ? fight : null;
}

function zukskip({ player }) {
  const fight = fightOf(player);
  if (!fight) return true;
  if (fight.stage !== "intro") { player.sendMessage("No cutscene is playing."); return true; }
  fight.skipIntro();
  return true;
}

function zukend({ player }) {
  const fight = fightOf(player);
  if (fight) fight.close(false);
  return true;
}

function zukphase(event) {
  const { player } = event;
  const fight = fightOf(player);
  if (!fight) return true;
  const n = Number((event.parts ?? [])[1]);
  const phases = Common.data.phases.map((p) => p.n).filter((p) => p > 1);
  if (!phases.includes(n)) { player.sendMessage(`::zukphase <n>, n is one of ${phases.join(", ")}.`); return true; }
  if (n <= fight.phase) { player.sendMessage(`He's already in phase ${fight.phase}.`); return true; }
  if (!fight.skipToPhase(n)) player.sendMessage("He has to be fighting first.");
  return true;
}

function zukshot(event) {
  const { player } = event;
  const n = Number((event.parts ?? [])[1]);
  const result = Cutscene.showShot(player, n);
  if (result >= 0) player.sendMessage(`::zukshot <1-${result}>`);
  else player.sendMessage(`Shot ${n}. ::zukcam to put your camera back.`);
  return true;
}

function zukcam({ player }) {
  player.getPacketSender().sendCameraReset();
  return true;
}

function zukreload({ player }) {
  player.sendMessage(Common.reload() ? "data/zuk.json reloaded." : "data/zuk.json didn't parse; the old data is kept (see the server log).");
  return true;
}

module.exports = { zuk, zukscene, zukskip, zukend, zukphase, zukshot, zukcam, zukreload };
