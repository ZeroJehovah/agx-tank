const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const source = fs.readFileSync(process.env.AGX_TANK_TEST_SOURCE ||
  path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixtures = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/immediate-crossfire.json'), 'utf8'));
const commands = o => JSON.parse(JSON.stringify(new vm.Script(source + '\nact')
  .runInNewContext({})(o).commands));

test('shield before the current two turrets can hit during the same tick', () => {
  assert.deepEqual(commands(structuredClone(fixtures[0].observation)), [
    {type: 'skill'}, {type: 'go'},
  ]);
});

for (const [name, change] of [
  ['two current guns against three HP', o => {o.me.hp = 3;}],
  ['spawn protection covering this tick', o => {o.me.effects.spawn_guard = 2;}],
  ['shield still on cooldown', o => {o.me.skillCd = 1;}],
  ['a shield already active', o => {o.me.shieldHp = 1; o.me.effects.shield = 10;}],
  ['a rival needing a turret turn', o => {o.rivals[0].turret = 3;}],
  ['a second shell that cannot arrive this tick', o => {
    o.rivals[1].x = 7.5; o.rivals[1].cell = [7, 9];
  }],
  ['only one visible gun at two HP', o => {o.rivals.pop();}],
]) {
  test(`keep the shield ready with ${name}`, () => {
    const o = structuredClone(fixtures[0].observation); change(o);
    assert.deepEqual(commands(o), [{type: 'go'}]);
  });
}

for (const fixture of fixtures.slice(1)) {
  test(`retain the original action instead of speculative shielding at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    assert.deepEqual(commands(structuredClone(fixture.observation)), fixture.expected);
  });
}

test('use the new muzzle cell when an enemy finishes moving before it fires', () => {
  const o = structuredClone(fixtures[0].observation);
  Object.assign(o.rivals[1], {moving: true, hull: 1, x: 8.1667, cell: [8, 9]});
  assert.deepEqual(commands(o), [{type: 'skill'}, {type: 'go'}]);
});

test('an enemy with two movement ticks left still fires from the previous cell', () => {
  const o = structuredClone(fixtures[0].observation);
  Object.assign(o.rivals[1], {moving: true, hull: 1, x: 7.8333, cell: [7, 9]});
  assert.deepEqual(commands(o), [{type: 'go'}]);
});
