// What a gathering run turns on when something attacks it
// (plugins/0-tsps-autoskill/autoskill/driver.js, worthTurningOn).
//
// Luka 11-14, mining iron south of Varrock: "my character runs their mines but then runs towards the Dark
// Wizards, stands there and then runs back to the mine and runs back, etc. Instead of just waiting in the area
// for the ores to respawn ... he keeps running away from the ore place even with a half inventory full."
//
// The dark wizards' circle is beside those rocks and they are aggressive. The run answered every one of them the
// way auto-retaliate would, by clicking Attack -- which WALKS THE PLAYER TO THE WIZARD. Mine, get shot at from
// across the clearing, walk over, kill it, walk back, mine, and again. So the rule is now about reach: what has
// come to the player is fought off, what is shooting from over there is left to it, and the mining goes on. A
// run whose own job is that monster still fights it wherever it stands, and a player who gets hurt still goes to
// the bank (driver.js `hurt`), so nothing here leaves anyone standing in a fight they are losing.
//
//   node --test tests/autoskill-fight-off.test.cjs
const assert = require('node:assert/strict');
const { test } = require('node:test');

const { worthTurningOn, FIGHT_OFF_TILES } = require('../plugins/0-tsps-autoskill/autoskill/driver');

const at = (x, y, z = 0) => ({ x, y, z });
const player = at(3286, 3365);

test('what has come to the player is fought off', () => {
  assert.equal(worthTurningOn({ attacker: at(3286, 3366), player }), true, 'a monster on the next tile');
  assert.equal(worthTurningOn({ attacker: at(3287, 3366), player }), true, 'a monster diagonally next to them');
  assert.equal(worthTurningOn({ attacker: at(3288, 3367), player }), true, `one ${FIGHT_OFF_TILES} tiles off`);
});

test('what is attacking from across the clearing is left to it', () => {
  // The dark wizards' circle, about a dozen tiles from the rocks: the whole of the bug.
  assert.equal(worthTurningOn({ attacker: at(3286, 3353), player }), false, 'a wizard a dozen tiles south');
  assert.equal(worthTurningOn({ attacker: at(3289, 3368), player }), false, 'one just out of reach');
  assert.equal(worthTurningOn({ attacker: at(3286, 3366, 1), player }), false, 'one on the floor above');
});

test("a run's own monster is fought wherever it stands", () => {
  // A fight run is there to kill the thing; it has to be able to walk to it.
  assert.equal(worthTurningOn({ attacker: at(3286, 3353), player, ours: true }), true);
  assert.equal(worthTurningOn({ attacker: at(3200, 3200, 2), player, ours: true }), true);
});

test('nothing to turn on is nothing to turn on', () => {
  assert.equal(worthTurningOn({ attacker: null, player }), false);
  assert.equal(worthTurningOn({ attacker: at(3286, 3366), player: null }), false);
});
