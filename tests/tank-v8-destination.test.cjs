const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const source = fs.readFileSync(process.env.AGX_TANK_TEST_SOURCE ||
  path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/v8-destination-1020.json'), 'utf8'));

test('reroute before entering the rival destination in the 10:20 recorded blocked move', () => {
  const act = new vm.Script(source + '\nact').runInNewContext({});
  const result = act(structuredClone(fixture.observation));
  // The rival is still reported at [10,14] but is moving north to [10,13].
  // The current southbound move ends at [10,12]; choose west for the next step.
  assert.deepEqual(JSON.parse(JSON.stringify(result.commands)), [
    {type: 'turn', side: 'right'}, {type: 'go'},
  ]);
});
