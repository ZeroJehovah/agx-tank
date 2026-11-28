const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {shotAt} = require('../tools/audit-tank-fire-cooldown.cjs');
const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/moving-aim-gap-committed.json'), 'utf8'));
const copy = value => JSON.parse(JSON.stringify(value));
const run = o => copy(new vm.Script(source + '\nact').runInNewContext({})(structuredClone(o)));
const options = new vm.Script(source + `
  (o, prefix = 0, committed = true) => {
    let result;
    TankKit.step(o, (me, rivals, game) => {
      result = attackOptions(me, game, rivals, prefix, committed);
    });
    return result;
  }`).runInNewContext({});

for (const fixture of fixtures) {
  test(`fire during the committed body step at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    const out = run(fixture.observation);
    assert.deepEqual(out.commands, fixture.expected);
    assert.deepEqual(out.commands.filter(c => ['go', 'turn', 'wait'].includes(c.type)), fixture.body);
    const planned = shotAt(fixture.observation, out);
    assert.equal(planned.tick, fixture.proposed_fire_tick);
    if (fixture.original_shot) {
      assert.equal(planned.tick, fixture.original_shot.frame);
      assert.equal(planned.dir, fixture.original_shot.event.dir);
    }
  });
}

const close = fixtures.find(f => f.tick === 506).observation;
for (const [name, fields] of [['empty ammo', {ammo: 0}], ['cooling gun', {fireCd: 1}]]) {
  test(`do not add the moving shot with ${name}`, () => {
    const o = structuredClone(close);
    Object.assign(o.me, fields);
    assert(!run(o).commands.some(c => c.type === 'fire'));
  });
}

test('use actual observed cooldown after an earlier added shot instead of repeating it', () => {
  const o = structuredClone(fixtures.find(f => f.tick === 188).observation);
  // A shot on 186 leaves three cooldown ticks in the observation before 188.
  // This supplies that resource state; it does not replay the changed world.
  o.me.fireCd = 3;
  assert(!run(o).commands.some(c => c.type === 'fire'));
});

test('exclude a contact after the rival has already completed its current step', () => {
  const o = structuredClone(close);
  // The eastbound rival is now in the final third of the same step.
  o.rivals[0].x = 6.1667;
  o.rivals[0].cell = [6, 9];
  assert(options(o, 0, false).best);
  assert.equal(options(o).best, null);
});

test('keep ordinary stationary-target aiming while excluding it from the extra moving shot', () => {
  const o = structuredClone(close);
  Object.assign(o.rivals[0], {x: 6.5, moving: false, cell: [6, 9]});
  assert(options(o, 0, false).best);
  assert.equal(options(o).best, null);
});

test('a preceding shield cannot postpone contact beyond the rival committed movement', () => {
  assert(options(structuredClone(close)).best);
  assert(options(structuredClone(close), 1, false).best);
  assert.equal(options(structuredClone(close), 1).best, null);
});

test('retain the already aligned shot without adding a turret turn', () => {
  const o = structuredClone(close);
  o.me.turret = 0;
  // The current tick must complete our step so the aligned gun uses cell 6.
  o.me.x = 6.1667;
  assert.deepEqual(run(o).commands, [{type: 'fire'}, {type: 'go'}]);
});
