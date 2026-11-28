const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const source = fs.readFileSync(process.env.AGX_TANK_TEST_SOURCE ||
  path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/bomb-memory.json'), 'utf8'));
const plain = value => JSON.parse(JSON.stringify(value));
for (const fixture of fixtures) {
  test(`avoid returning toward a previously seen bomb at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    const act = new vm.Script(source + '\nact').runInNewContext({});
    let output;
    for (const o of fixture.observations) output = act(structuredClone(o));
    assert.deepEqual(plain(output.commands), fixture.expected);
    const fresh = new vm.Script(source + '\nact').runInNewContext({});
    const last = structuredClone(fixture.observations.at(-1));
    last.map ||= fixture.observations[0].map;
    assert.notDeepEqual(plain(fresh(last).commands), fixture.expected);
  });
}

function memory() {
  const remember = new vm.Script(source + '\nrememberBombs').runInNewContext({});
  return (tick, bombs = []) => {
    const game = {tick, bombs: structuredClone(bombs)};
    remember(game);
    return plain(game.bombs);
  };
}
const bomb = {x: 9.5, y: 4.5, owner: 0, fuse: 3};

test('visibility loss preserves the observed countdown through the explosion tick', () => {
  const observe = memory();
  assert.deepEqual(observe(100, [bomb]), [bomb]);
  assert.deepEqual(observe(101), [{...bomb, fuse: 2}]);
  assert.deepEqual(observe(102), [{...bomb, fuse: 1}]);
  assert.deepEqual(observe(103), []);
});

test('a bomb never seen in this context is not inferred', () => {
  assert.deepEqual(memory()(100), []);
});

test('a repeated same-tick plan does not decrement or duplicate a bomb', () => {
  const observe = memory();
  const seen = observe(100, [bomb]);
  assert.deepEqual(observe(100, seen), seen);
  assert.deepEqual(observe(101), [{...bomb, fuse: 2}]);
});

test('a renewed visible observation supplies the current fuse', () => {
  const observe = memory(); observe(100, [bomb]);
  assert.deepEqual(observe(101, [{...bomb, fuse: 4}]), [{...bomb, fuse: 4}]);
  assert.deepEqual(observe(104), [{...bomb, fuse: 1}]);
  assert.deepEqual(observe(105), []);
});

test('overlapping observed bombs retain separate owners and expiry times', () => {
  const observe = memory(); observe(100, [bomb, {...bomb, owner: 1, fuse: 5}]);
  assert.deepEqual(observe(103), [{...bomb, owner: 1, fuse: 2}]);
});

test('rewinding the game clock clears prior game memory', () => {
  const observe = memory(); observe(100, [bomb]);
  assert.deepEqual(observe(0), []);
});
