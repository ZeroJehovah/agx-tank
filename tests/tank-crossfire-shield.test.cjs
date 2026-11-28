const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const file = process.env.AGX_TANK_TEST_SOURCE || path.join(__dirname, '../agents/tank/agent.js');
const script = new vm.Script(fs.readFileSync(file, 'utf8') + '\nact', { filename: file });
const agent = () => script.runInNewContext({});

function snapshot({ me = {}, rivals = [], shells = [], pickups = [], bombs = [], blocks = [] } = {}) {
  const grid = Array.from({ length: 21 }, (_, y) => Array.from({ length: 21 }, (_, x) =>
    x === 0 || x === 20 || y === 0 || y === 20 ? 's' : '.'));
  for (const [x, y, tile] of blocks) grid[y][x] = tile;
  return {
    tick: 70, first: true, size: 21, center: [10.5, 10.5], map: grid.map(row => row.join('')),
    me: {
      seat: 0, x: 10.5, y: 10.5, cell: [10, 10], moving: false, hull: 0, turret: 0,
      hp: 3, ammo: 4, fireCd: 0, skillCd: 0, shieldHp: 0, effects: {}, ...me,
    },
    rivals, shells, pickups, bombs, board: [], events: [],
  };
}

const types = out => Array.from(out.commands, c => c.type);

function nextBodyDirection(out, heading) {
  for (const c of out.commands) {
    if (c.type === 'go') return heading;
    if (c.type === 'turn') heading = (heading + (c.side === 'right' ? 1 : 3)) % 4;
  }
  return null;
}

const crossfireFixtures = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/multi-rival-shield.json'), 'utf8'));
for (const fixture of crossfireFixtures) {
  test(`shield before two visible rivals can hit at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    const o = structuredClone(fixture.observation);
    assert.equal(types(agent()(o))[0], 'skill');
  });
}

function crossfire({ hp = 2, rivals, effects = {}, skillCd = 0, shieldHp = 0, blocks = [] } = {}) {
  return snapshot({
    me: { hp, fireCd: 3, effects, skillCd, shieldHp },
    rivals: rivals || [
      {seat: 1, x: 9.5, y: 10.5, cell: [9, 10], moving: false, hull: 0, turret: 0, hp: 3, effects: {}},
      {seat: 2, x: 11.5, y: 10.5, cell: [11, 10], moving: false, hull: 0, turret: 0, hp: 3, effects: {}},
    ],
    blocks,
  });
}

test('shield at two HP against two adjacent rivals that can each turn and fire', () => {
  assert.equal(types(agent()(crossfire()))[0], 'skill');
});

test('one moving rival with several possible firing origins does not count twice', () => {
  const o = crossfire();
  o.rivals = [{...o.rivals[0], moving: true, y: 10.1667, cell: [9, 10], hull: 2}];
  assert(!types(agent()(o)).includes('skill'));
});

test('two possible one-point shots do not justify the lethal crossfire rule at three HP', () => {
  assert(!types(agent()(crossfire({hp: 3}))).includes('skill'));
});

test('three nearby rivals can justify shielding at three HP', () => {
  const o = crossfire({hp: 3});
  o.rivals.push({seat: 3, x: 10.5, y: 9.5, cell: [10, 9], moving: false,
    hull: 1, turret: 2, hp: 3, effects: {}});
  assert.equal(types(agent()(o))[0], 'skill');
});

test('a second rival too far away to hit in two ticks does not complete the crossfire', () => {
  const o = crossfire();
  o.rivals[1] = {...o.rivals[1], x: 13.5, cell: [13, 10]};
  assert(!types(agent()(o)).includes('skill'));
});

test('a blocked diagonal leaves only one reachable attacker', () => {
  const o = crossfire({blocks: [[9, 10, 's'], [10, 9, 's']]});
  o.rivals[0] = {...o.rivals[0], y: 9.5, cell: [9, 9]};
  assert(!types(agent()(o)).includes('skill'));
});

test('spawn protection spanning both reaction ticks keeps the shield ready', () => {
  assert(!types(agent()(crossfire({effects: {spawn_guard: 3}}))).includes('skill'));
});

test('crossfire does not queue an unavailable or already active shield', () => {
  assert(!types(agent()(crossfire({skillCd: 1}))).includes('skill'));
  assert(!types(agent()(crossfire({shieldHp: 2, effects: {shield: 20}}))).includes('skill'));
});

