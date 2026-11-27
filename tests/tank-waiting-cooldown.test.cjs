const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(process.env.AGX_TANK_TEST_SOURCE || path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/waiting-cooldown-intercept.json')));
const ownFixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/own-ricochet-path.json')));
const observe = () => structuredClone(fixture.observation);
const act = o => JSON.parse(JSON.stringify(new vm.Script(source + '\nact').runInNewContext({})(o).commands));

test('aim during cooldown while the committed movement finishes before a planned wait', () => {
  // Incoming at (10.5, 6.5) heads south. Aim north at 507, fire from
  // (10.5, 9.5) at 508; both shells reach (10.5, 8.5) in its second half.
  // Without that clash, the original shell hits the waiting tank at 509.
  assert.deepEqual(act(observe()), fixture.expected);
});

test('the final movement tick also permits the delayed shot before waiting', () => {
  const o = observe(); o.me.y = 9.8333;
  assert.deepEqual(act(o), fixture.expected);
});

test('final-cooldown interception can coexist with canceling an own ricochet path', () => {
  const o = structuredClone(ownFixtures.find(f => f.job.startsWith('c651fdcf')).observation);
  o.me.fireCd = 1; o.me.skillCd = 20; o.rivals = [];
  o.shells.push([12.5, 11.5, 2, 1]);
  assert.deepEqual(act(o), [{type:'aim', dir:6}, {type:'fire'}]);
});

test('waiting extension does not admit a stationary tank or a hit before cooldown ends', () => {
  const stationary = observe(); stationary.me.moving = false; stationary.me.y = 9.5;
  assert(!act(stationary).some(c => c.type === 'fire'));
  const early = observe(); early.shells[0][1] = 8.5;
  assert(!act(early).some(c => c.type === 'fire'));
});

test('empty ammunition, longer cooldown and same-owner shells remain excluded while waiting', () => {
  const empty = observe(); empty.me.ammo = 0;
  assert(!act(empty).some(c => c.type === 'fire'));
  const cooling = observe(); cooling.me.fireCd = 2;
  assert(!act(cooling).some(c => c.type === 'fire'));
  const own = observe(); own.shells[0][3] = own.me.seat;
  assert(!act(own).some(c => c.type === 'fire'));
});

test('a ready shield retains priority over waiting cooldown interception', () => {
  const o = observe(); o.me.skillCd = 0;
  assert.deepEqual(act(o), [{type:'skill'}, {type:'wait'}]);
});
