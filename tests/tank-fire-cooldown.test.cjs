const assert = require('node:assert/strict');
const {test} = require('node:test');
const {shotAt, filterCooldown, filterRecordedLifetime, matchRecordedShots} = require('../tools/audit-tank-fire-cooldown.cjs');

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

test('death after a turret prefix cancels the delayed shot but preserves same-tick fire and a new life', () => {
  const shots = [
    {observation_tick: 384, tick: 384, life: 0, dir: 6},
    {observation_tick: 384, tick: 385, life: 0, dir: 0},
    {observation_tick: 415, tick: 416, life: 1, dir: 2},
  ];
  const result = filterRecordedLifetime(shots, [384], 967);
  assert.deepEqual(result.active, [shots[0], shots[2]]);
  assert.deepEqual(result.canceled, [{...shots[1], reason: 'recorded_death_before_launch', boundary_tick: 384}]);
  matchRecordedShots(result.active, [
    {frame: 384, event: {dir: 6}}, {frame: 416, event: {dir: 2}},
  ]);
});

test('match end excludes a later queued shot, retaining a shot on the final tick', () => {
  const shots = [
    {observation_tick: 1199, tick: 1200, life: 0, dir: 0},
    {observation_tick: 1200, tick: 1201, life: 0, dir: 2},
  ];
  const result = filterRecordedLifetime(shots, [], 1200);
  assert.deepEqual(result.active, [shots[0]]);
  assert.equal(result.canceled[0].reason, 'recorded_match_end_before_launch');
});

test('unexplained missing shots and mismatched referee shots remain errors', () => {
  const {active} = filterRecordedLifetime([{observation_tick: 384, tick: 385, life: 0, dir: 0}], [390], 967);
  assert.throws(() => matchRecordedShots(active, []), /shot count/);
  assert.throws(() => matchRecordedShots(active, [{frame: 386, event: {dir: 0}}]), /fire tick/);
  assert.throws(() => matchRecordedShots(active, [{frame: 385, event: {dir: 1}}]), /fire direction/);
});

test('a proposal cannot silently switch recorded lives or originate after its death', () => {
  assert.throws(() => filterRecordedLifetime([
    {observation_tick: 385, tick: 386, life: 0, dir: 0},
  ], [384], 967), /recorded life/);
  assert.throws(() => filterRecordedLifetime([
    {observation_tick: 384, tick: 385, life: 1, dir: 0},
  ], [384], 967), /recorded life/);
});
