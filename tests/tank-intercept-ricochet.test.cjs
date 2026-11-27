const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(process.env.AGX_TANK_TEST_SOURCE || path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/own-ricochet-path.json')));
function overlap() {
  const o = structuredClone(fixtures.find(f => f.job.startsWith('c651fdcf')).observation);
  o.me.fireCd = 0;
  o.me.skillCd = 20;
  o.rivals = [];
  o.shells.push([12.5, 11.5, 2, 1]);
  return o;
}
const act = o => JSON.parse(JSON.stringify(new vm.Script(source + '\nact').runInNewContext({})(o).commands));

test('stop the next step toward an own return while intercepting a different enemy shell', () => {
  // At tick 530, the committed move ends at (14.5, 11.5). The enemy
  // reaches (14, 11.5) in the first half, then the tank in the second.
  // Aim west at 529; a shot from (14.5, 11.5) at 530 also reaches
  // (14, 11.5) in the first half, before tank contact. The next eastward
  // step would enter the independent own-shell return and must be omitted.
  assert.deepEqual(act(overlap()), [{type:'aim', dir:6}, {type:'fire'}]);
});

test('the route hazard does not make same-owner shells interception targets', () => {
  const o = overlap();
  o.shells.at(-1)[3] = o.me.seat;
  assert.deepEqual(act(o), [{type:'wait'}]);
});

test('empty ammunition or a longer cooldown keeps the safe route without firing', () => {
  const empty = overlap(); empty.me.ammo = 0;
  assert.deepEqual(act(empty), [{type:'wait'}]);
  const cooling = overlap(); cooling.me.fireCd = 2;
  assert.deepEqual(act(cooling), [{type:'wait'}]);
});

test('a ready shield keeps priority when both the direct threat and future return are visible', () => {
  const o = overlap(); o.me.skillCd = 0;
  assert.deepEqual(act(o), [{type:'skill'}, {type:'wait'}]);
});
