const assert = require('node:assert/strict');
const test = require('node:test');
const {resourceStep, scheduleResources} = require('../tools/audit-tank-fire-resources.cjs');

const full = () => ({ammo: 4, reload: 0, cooldown: 0, alive: true, life: 0});
const shot = (tick, life = 0) => ({tick, dir: 0, life, observation_tick: tick});

test('a first shot starts both timers before the tick-end decrement', () => {
  // Original 7eff9ead tick 58: ammo 4 -> 3, reload 11, fire_cd 4.
  const result = resourceStep(full(), {shots: [shot(58)]});
  assert.deepEqual(result.state, {ammo: 3, reload: 11, cooldown: 4, alive: true, life: 0});
  assert.equal(result.accepted.length, 1);
});

test('reload completing this tick cannot fund an earlier same-tick shot', () => {
  const first = resourceStep({...full(), ammo: 0, reload: 1}, {shots: [shot(10)]});
  assert.deepEqual(first.rejected[0].reasons, ['ammo']);
  assert.deepEqual(first.state, {...full(), ammo: 1, reload: 12});
  const next = resourceStep(first.state, {shots: [shot(11)]});
  assert.equal(next.accepted.length, 1);
  assert.equal(next.state.ammo, 0);
  assert.equal(next.state.cooldown, 4);
});

test('an ammo pickup follows fire and clears an existing reload timer', () => {
  // Original 03346243 tick 400 fires with ammo 3/reload 9 and then picks up.
  const result = resourceStep({...full(), ammo: 3, reload: 9}, {shots: [shot(400)], ammoPickup: true});
  assert.equal(result.accepted[0].resources_before.ammo, 3);
  assert.deepEqual(result.state, {...full(), cooldown: 4});
});

test('a later same-tick ammo pickup cannot rescue an empty-magazine shot', () => {
  const result = resourceStep({...full(), ammo: 0, reload: 8}, {shots: [shot(10)], ammoPickup: true});
  assert.equal(result.accepted.length, 0);
  assert.deepEqual(result.rejected[0].reasons, ['ammo']);
  assert.deepEqual(result.state, full());
});

test('a shot on the death tick launches but the reload does not advance', () => {
  // Original 0b3fc8ab tick 760: shot + kill, reload 12 and fire_cd 4.
  const result = resourceStep(full(), {shots: [shot(760)], death: true});
  assert.equal(result.accepted.length, 1);
  assert.deepEqual(result.state, {ammo: 3, reload: 12, cooldown: 4, alive: false, life: 1});
  const next = resourceStep(result.state, {});
  assert.deepEqual(next.state, {...result.state, cooldown: 3});
});

test('respawn restores resources without restoring the old life identity', () => {
  const result = resourceStep({ammo: 0, reload: 7, cooldown: 0, alive: false, life: 2}, {respawn: true});
  assert.deepEqual(result.state, {...full(), life: 2});
  assert.throws(() => resourceStep(result.state, {shots: [shot(99, 1)]}), /life contradicts/);
});

test('a rejected cooldown proposal does not postpone the next ready tick', () => {
  const first = resourceStep({...full(), ammo: 3, reload: 5, cooldown: 1}, {shots: [shot(10)]});
  assert.deepEqual(first.rejected[0].reasons, ['cooldown']);
  assert.equal(first.state.cooldown, 0);
  const next = resourceStep(first.state, {shots: [shot(11)]});
  assert.equal(next.accepted.length, 1);
});

test('resource failures expose both causes instead of inventing rejection priority', () => {
  const result = resourceStep({...full(), ammo: 0, reload: 8, cooldown: 2}, {shots: [shot(10)]});
  assert.deepEqual(result.rejected[0].reasons, ['cooldown', 'ammo']);
  assert.equal(result.state.cooldown, 1);
  assert.equal(result.state.reload, 7);
});

test('a completed magazine stops its reload clock', () => {
  const result = resourceStep({...full(), ammo: 3, reload: 1}, {});
  assert.deepEqual(result.state, full());
  assert.deepEqual(resourceStep(result.state, {}).state, full());
});

test('original-frame verification rejects mismatched resource timing', () => {
  const recorded = {initial: full(), ticks: [{tick: 1, actual: {...full(), ammo: 3, reload: 12, cooldown: 4}}]};
  assert.throws(() => scheduleResources(recorded, [shot(1)], true), /resources disagree/);
  recorded.ticks[0].actual.reload = 11;
  assert.equal(scheduleResources(recorded, [shot(1)], true).accepted.length, 1);
});
