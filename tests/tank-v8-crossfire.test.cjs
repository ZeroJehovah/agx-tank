const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const source = fs.readFileSync(process.env.AGX_TANK_TEST_SOURCE ||
  path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/v8-crossfire-1040.json'), 'utf8'));
const act = o => JSON.parse(JSON.stringify(new vm.Script(source + '\nact')
  .runInNewContext({})(o).commands));

test('use a ready shield before the two-rival fatal volley seen in the V8 match', () => {
  assert.deepEqual(act(structuredClone(fixture.observation)), [
    {type: 'skill'}, {type: 'go'},
  ]);
});

test('the same two guns do not trigger the crossfire rule at three HP', () => {
  const o = structuredClone(fixture.observation);
  o.me.hp = 3;
  assert(!act(o).some(c => c.type === 'skill'));
});

test('an unavailable shield leaves the existing action legal', () => {
  const o = structuredClone(fixture.observation);
  o.me.skillCd = 1;
  assert.deepEqual(act(o), [{type: 'go'}]);
});
