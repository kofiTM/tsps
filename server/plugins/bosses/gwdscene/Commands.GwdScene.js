/**
 * ::gwdscene1 [act]  the God Wars story: how Nex was imprisoned (from act 1-5, default 1).
 * ::gwdskip          ends the story scene you're watching.
 * ::gwdreload        reads data/*.json again (::gwdscene1 does it anyway).
 */
const Common = require("./Common.GwdScene");
const { GwdScene, sceneOf } = require("./Scene.GwdScene");

function play(event, name) {
  const { player } = event;
  if (sceneOf(player)) { player.sendMessage("You're already watching. ::gwdskip to stop."); return true; }
  if (player.getPrivateArea?.()) { player.sendMessage("Leave the instance you're in first."); return true; }
  Common.reload();
  const data = Common.scene(name);
  if (!data) { player.sendMessage(`No scene data/${name}.json (see the server log).`); return true; }
  const acts = data.acts.length;
  const asked = Number((event.parts ?? [])[1]);
  const first = Number.isInteger(asked) ? Math.max(1, Math.min(acts, asked)) : 1;
  new GwdScene(player, name, data, first).start();
  player.sendMessage(`${data.title}${first > 1 ? ` (from act ${first})` : ""}. ::gwdskip to stop.`);
  return true;
}

const gwdscene1 = (event) => play(event, "gwdscene1");

function gwdskip({ player }) {
  const scene = sceneOf(player);
  if (scene) { scene.finish(); return true; }
  // Nothing playing: still clear a black screen or a held camera left behind.
  const sender = player.getPacketSender();
  sender.closeSubInterface((161 << 16) | 1);
  sender.sendCameraReset();
  player.sendMessage("You're not watching a God Wars story scene (screen and camera cleared).");
  return true;
}

function gwdreload({ player }) {
  player.sendMessage(Common.reload() ? "God Wars scene data reloaded." : "A scene file didn't parse; its old data is kept (see the server log).");
  return true;
}

module.exports = { gwdscene1, gwdskip, gwdreload };
