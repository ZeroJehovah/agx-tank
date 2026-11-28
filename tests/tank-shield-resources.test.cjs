const assert = require('node:assert/strict');
const {test} = require('node:test');
const {skillAt, filterCooldown, cooldownAt, fixedAbsorption} = require('../tools/audit-tank-shield-resources.cjs');
const {filterRecordedLifetime} = require('../tools/audit-tank-fire-cooldown.cjs');
const hit = (frame, damage = 1) => ({frame, event: {type: 'hit', target: 0, damage}});

test('shield cooldown remains active after a death and revival', () => {
  const first = {tick: 100, life: 0}, second = {tick: 150, life: 1};
  const result = filterCooldown([first, second]);
  assert.deepEqual(result.accepted, [first]);
  assert.equal(result.rejected[0].ready_at, 220);
  assert.equal(cooldownAt(150, [first]), 70);
});
test('a later life can use the skill at the same global ready tick', () => {
  assert.equal(filterCooldown([{tick: 100, life: 0}, {tick: 220, life: 1}]).accepted.length, 2);
});
test('the recorded final cooldown tick permits a next-tick skill', () => {
  assert.equal(cooldownAt(483, [{tick: 364}]), 1);
  assert.equal(cooldownAt(484, [{tick: 364}]), 0);
  assert.equal(skillAt({tick: 483, me: {deaths: 2}}, {commands: [{type: 'aim', dir: 5}, {type: 'skill'}, {type: 'go'}]}).tick, 484);
});
test('post-update frames include the fresh skill first cooldown decrement', () => {
  assert.equal(cooldownAt(100, [{tick: 100}], true), 119);
  assert.equal(cooldownAt(101, [{tick: 100}]), 119);
});
test('multiple simultaneous hits share the two-point capacity', () => {
  assert.deepEqual([...fixedAbsorption([{tick: 10}], [hit(10, 1), hit(10, 2), hit(11, 1)], 0)], [[10, 2]]);
});
test('a remaining capacity point expires at the thirty-tick boundary', () => {
  assert.deepEqual([...fixedAbsorption([{tick: 10}], [hit(39), hit(40)], 0)], [[39, 1]]);
});
test('a recorded death clears capacity and cannot reactivate an earlier skill', () => {
  const events = [hit(11), {frame: 12, event: {type: 'kill', victim: 0}}, hit(13)];
  assert.deepEqual([...fixedAbsorption([{tick: 10}], events, 0)], [[11, 1]]);
});
test('a queued skill canceled by the original death consumes no cooldown', () => {
  const canceled = {tick: 101, life: 0, observation_tick: 100};
  const lifetime = filterRecordedLifetime([canceled], [100], 150);
  assert.equal(lifetime.active.length, 0);
  assert.equal(filterCooldown(lifetime.active).accepted.length, 0);
});
test('a ready stationary turn shares the first gun tick before a delayed shield', () => {
  const o = {tick: 67, me: {deaths: 0, moving: false}};
  const action = {commands: [{type: 'fire'}, {type: 'turn', side: 'left'}, {type: 'skill'}, {type: 'go'}]};
  assert.equal(skillAt(o, action).tick, 68);
});
test('a stationary wait does not itself postpone a same-tick gun skill', () => {
  assert.equal(skillAt({tick: 67, me: {deaths: 0, moving: false}},
    {commands: [{type: 'wait'}, {type: 'skill'}]}).tick, 67);
});
test('a body behind an existing movement cannot be assumed ready now', () => {
  assert.throws(() => skillAt({tick: 67, me: {deaths: 0, moving: true}},
    {commands: [{type: 'fire'}, {type: 'turn', side: 'left'}, {type: 'skill'}]}), /not ready/);
});
test('two queued body commands before a skill require a fuller body model', () => {
  assert.throws(() => skillAt({tick: 67, me: {deaths: 0, moving: false}},
    {commands: [{type: 'turn', side: 'left'}, {type: 'turn', side: 'left'}, {type: 'skill'}]}), /not ready/);
});
test('a body behind a second gun prefix cannot execute in the current tick', () => {
  assert.throws(() => skillAt({tick: 67, me: {deaths: 0, moving: false}},
    {commands: [{type: 'aim', dir: 4}, {type: 'fire'}, {type: 'turn', side: 'left'}, {type: 'skill'}]}), /not ready/);
});
