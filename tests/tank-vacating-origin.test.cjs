const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const script = new vm.Script(source + '\nact');
const run = o => JSON.parse(JSON.stringify(script.runInNewContext({})(structuredClone(o))));
const directions = [[0, -1], [1, 0], [0, 1], [-1, 0]];
function nextCell(o, out) {
  let hull = o.me.hull;
  for (const c of out.commands) {
    if (c.type === 'turn') hull = (hull + (c.side === 'right' ? 1 : 3)) % 4;
    if (c.type === 'go') return o.me.cell.map((v, i) => v + directions[hull][i]);
  }
  return null;
}

const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/vacating-rival-origins.json')));
for (const f of fixtures) {
  test(`avoid an immediate step into the occupied origin at ${f.job.slice(0, 8)}:${f.tick}`, () => {
    const out = run(f.observation);
    assert.notDeepEqual(nextCell(f.observation, out), f.blocked_target);
    assert(out.commands.length > 0 && out.commands.length <= 16);
    assert(out.commands.filter(c => c.type === 'skill').length <= 1);
    if (f.original_commands.some(c => c.type === 'skill'))
      assert.equal(out.commands[0].type, 'skill');
  });
}

function approach() {
  return {
    tick: 70, first: true, size: 21, center: [10.5, 10.5],
    map: Array.from({length: 21}, (_, y) => Array.from({length: 21}, (_, x) =>
      !x || !y || x === 20 || y === 20 ? 's' : '.').join('')),
    me: {seat: 0, x: 10.5, y: 10.5, cell: [10, 10], moving: false, hull: 1,
      turret: 0, hp: 3, ammo: 0, fireCd: 0, skillCd: 30, shieldHp: 0, effects: {}},
    rivals: [{seat: 1, x: 11.5, y: 9.8333, cell: [11, 9], moving: true,
      hull: 0, turret: 0, hp: 3, effects: {}}],
    pickups: [['star', 12.5, 10.5]], shells: [], bombs: [], board: [], events: [],
  };
}

test('avoid the vacating origin in each cardinal orientation', () => {
  for (let rotation = 0; rotation < 4; rotation++) {
    const o = approach();
    const rotate = (x, y) => {
      for (let i = 0; i < rotation; i++) [x, y] = [21 - y, x];
      return [x, y];
    };
    for (const tank of [o.me, ...o.rivals]) {
      [tank.x, tank.y] = rotate(tank.x, tank.y);
      tank.cell = rotate(tank.cell[0] + 0.5, tank.cell[1] + 0.5).map(Math.floor);
      tank.hull = (tank.hull + rotation) % 4;
      tank.turret = (tank.turret + 2 * rotation) % 8;
    }
    o.pickups[0].splice(1, 2, ...rotate(12.5, 10.5));
    const blocked = rotate(11.5, 10.5).map(Math.floor);
    assert.notDeepEqual(nextCell(o, run(o)), blocked);
  }
});

test('a required turn lets the rival finish before the forward command', () => {
  const o = approach(); o.me.hull = 0;
  assert.deepEqual(nextCell(o, run(o)), [11, 10]);
});

test('an own committed step gives the rival time to vacate its origin', () => {
  const o = approach(); o.me.x = 10.1667; o.me.moving = true;
  assert.deepEqual(nextCell(o, run(o)), [11, 10]);
});

test('a stationary rival in the next row no longer occupies the old origin', () => {
  const o = approach(); o.rivals[0].moving = false; o.rivals[0].y = 9.5;
  assert.deepEqual(nextCell(o, run(o)), [11, 10]);
});

test('an unseen rival does not reserve a cell', () => {
  const o = approach(); o.rivals = [];
  assert.deepEqual(nextCell(o, run(o)), [11, 10]);
});
