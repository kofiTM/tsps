/**
 * The stage: a private copy of the God Wars Dungeon and the Ancient Prison (every plane, unturned),
 * so the story's armies are seen by the watcher alone and the real dungeon's monsters aren't there.
 * Tiles in the scene data are the real map's; real() turns them into the copy's.
 *
 * Nothing in here fights: no npc attacks or is attacked, none is aggressive, no teleports out.
 * Leaving it (a logout) ends the scene, which puts the watcher back where they started.
 */
const Common = require("./Common.GwdScene");

const PLANES = 4;
let StageArea = null;

function areaClass() {
  if (StageArea) return StageArea;
  const { TemplatedInstanceArea } = Common.core;
  StageArea = class GwdStage extends TemplatedInstanceArea {
    constructor(owner, copy) {
      super(copy.width, copy.height);
      this.owner = owner;
      this.copy = copy;
      this.scene = null;
      this.gwdStage = true;
      for (let z = 0; z < PLANES; z++) {
        for (let x = 0; x < copy.width; x++) {
          for (let y = 0; y < copy.height; y++) {
            this.setChunk(z, x, y, { sourceChunkX: copy.chunkX + x, sourceChunkY: copy.chunkY + y, sourcePlane: z, rotation: 0 });
          }
        }
      }
    }

    getName() { return "God Wars story"; }
    isMulti() { return true; }
    allowSummonPet() { return false; }
    barsFollowers() { return true; }
    canTeleport() { return false; }
    canAttack() { return false; }
    npcAggression() { return false; }
    getMusicTrack() { return this.scene?.music ?? null; }

    /** A real tile [x, y, z] in the copy. */
    real([x, y, z = 0]) {
      return this.tile(x - this.copy.chunkX * 8, y - this.copy.chunkY * 8, z);
    }

    postLeave(mobile, logout) {
      super.postLeave(mobile, logout);
      if (mobile === this.owner) this.scene?.ownerLeft(logout);
    }

    destroy() {
      if (this.isDestroyed()) return;
      for (const entity of [...this.entities]) {
        if (!entity.isNpc?.()) continue;
        this.detach?.(entity);
        if (entity.isRegistered?.()) Common.api.removeNpc(entity);
      }
      super.destroy();
    }
  };
  return StageArea;
}

function open(owner, copy) {
  return new (areaClass())(owner, copy);
}

module.exports = { open };
