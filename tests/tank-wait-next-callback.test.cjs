const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {test} = require('node:test');
const {validate} = require('../tools/check-tank-trace.cjs');
const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/wait-next-callback.json')));
const input = () => structuredClone(fixture.observation);
const plain = value => JSON.parse(JSON.stringify(value));
const act = o => plain(new vm.Script(source + '\nact').runInNewContext({})(o));

test('start the north step before the 22:15 own-shell contact on the next wait callback', () => {
  const o = input(), out = act(o);
  validate(out, o.first);
  assert.deepEqual(out, fixture.expected);
});

test('the return at the next wait callback remains a route warning without assumed damage', () => {
  const inspect = new vm.Script(source + `\no => {
    let value;
    TankKit.step(o,(me,rivals,game) => {
      const shells=shellRays(me,game,rivals), blasts=blastZones(game);
      value={wait:risk(me,null,shells,[],blasts),north:risk(me,0,shells,[],blasts)};
    });
    return value;
  }`).runInNewContext({});
  const r = plain(inspect(input()));
  assert(r.wait.cost > r.north.cost);
  assert.equal(r.wait.hpLoss, 0);
  assert.equal(r.north.hpLoss, 0);
  assert.equal(r.wait.firstHit, null);
  assert.equal(r.north.firstHit, null);
});

test('a missing or enemy-owned shell keeps the original east objective', () => {
  const empty = input(); empty.shells = [];
  assert.deepEqual(act(empty), fixture.recorded);
  const enemy = input(); enemy.shells[0][3] = 0;
  assert.deepEqual(act(enemy), fixture.recorded);
});

test('a brick absorbs the ray before the return instead of requiring the north step', () => {
  const o = input(); o.map = o.map.map(row => row.replaceAll('s', 'b'));
  assert.deepEqual(act(o), fixture.recorded);
});

for (const [name, effect, duration, expected] of [
  ['spawn guard expires before contact', 'spawn_guard', 3, fixture.expected],
  ['spawn guard includes contact tick', 'spawn_guard', 4, fixture.recorded],
  ['shield expires before contact', 'shield', 3, fixture.expected],
  ['shield includes contact tick', 'shield', 4, fixture.recorded],
]) test(name, () => {
  const o = input(); o.me.effects[effect] = duration;
  if (effect === 'shield') o.me.shieldHp = 1;
  assert.deepEqual(act(o), expected);
});

test('the return warning keeps the guns idle while one HP asks for its body-ready view', () => {
  const o = input(); o.me.hp = 1; o.me.skillCd = 0;
  assert.deepEqual(act(o), {commands:[],speech:[]});
});

test('an obstructed north cell keeps the original available body route', () => {
  const o = input(), row = o.map[7].split(''); row[10] = 's'; o.map[7] = row.join('');
  assert.deepEqual(act(o), fixture.recorded);
});
