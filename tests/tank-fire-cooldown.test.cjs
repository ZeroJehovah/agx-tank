const assert = require('node:assert/strict');
const {test} = require('node:test');
const {shotAt, filterCooldown} = require('../tools/audit-tank-fire-cooldown.cjs');

test('fire at the cooldown boundary is accepted; a suppressed proposal does not extend cooldown', () => {
  const shot = tick => ({tick, life: 0, dir: 0});
  const result = filterCooldown([shot(100), shot(104), shot(105)]);
  assert.deepEqual(result.accepted.map(s => s.tick), [100, 105]);
  assert.equal(result.conflicts[0].ready_at, 105);
});

test('an earlier added shot can displace a recorded shot', () => {
  const result = filterCooldown([{tick: 101, life: 0, dir: 2}, {tick: 103, life: 0, dir: 4}]);
  assert.equal(result.accepted.length, 1);
  assert.equal(result.conflicts[0].shot.tick, 103);
  assert.equal(result.conflicts[0].previous_accepted_shot.tick, 101);
});

test('recorded respawn resets the fire cooldown', () => {
  assert.equal(filterCooldown([{tick: 100, life: 0, dir: 0}, {tick: 101, life: 1, dir: 0}]).conflicts.length, 0);
});

test('launch timing accounts for queued turret commands', () => {
  const shot = shotAt({tick: 100, me: {deaths: 1, turret: 0}},
    {commands: [{type: 'skill'}, {type: 'aim', dir: 3}, {type: 'fire'}, {type: 'go'}]});
  assert.deepEqual(shot, {tick: 102, dir: 3, life: 1, observation_tick: 100});
});

test('fire behind a body command is rejected instead of assigned a guessed tick', () => {
  assert.throws(() => shotAt({tick: 100, me: {deaths: 0, turret: 0}},
    {commands: [{type: 'go'}, {type: 'fire'}]}), /body command/);
});
