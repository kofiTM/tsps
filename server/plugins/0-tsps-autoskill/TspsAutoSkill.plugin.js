"use strict";
// Auto-skill (custom, CUSTOM.md): an orb by the minimap, after the Activity Adviser, opens a window listing what
// can be gathered near the player (rocks, trees, fishing spots) and the banks nearest; the player ticks what to
// gather, sets the shares, picks a bank (or to drop, or stop), and Start has them gather it as a sim player does,
// with their own clicks: switching as rocks and trees deplete, banking when full and walking back.
const { startAutoSkill } = require("./autoskill/main");

module.exports = {
  name: "TspsAutoSkill",
  register(api) {
    startAutoSkill(api);
  },
};
