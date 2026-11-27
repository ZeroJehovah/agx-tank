const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const file = path.join(__dirname, '../agents/tank/agent.js');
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

const committedCellFixtures = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/committed-rival-cells.json'), 'utf8'));

function nextBodyDirection(out, heading) {
  for (const c of out.commands) {
    if (c.type === 'go') return heading;
    if (c.type === 'turn') heading = (heading + (c.side === 'right' ? 1 : 3)) % 4;
  }
  return null;
}

for (const fixture of committedCellFixtures) {
  test(`avoid the observed moving rival destination that blocked go at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    const o = structuredClone(fixture.observation), out = agent()(o);
    const dir = nextBodyDirection(out, o.me.hull);
    if (dir !== null) {
      const [dx, dy] = [[0, -1], [1, 0], [0, 1], [-1, 0]][dir];
      assert.notDeepEqual([o.me.cell[0] + dx, o.me.cell[1] + dy], fixture.blocked_target);
    }
    if (fixture.tick === 366) assert(types(out).includes('fire'));
  });
}

function starBesideMovingRival(rival) {
  return snapshot({
    me: {hull: 1, ammo: 0, skillCd: 30},
    pickups: [['star', 12.5, 10.5]],
    rivals: [{seat: 1, x: 11.5, y: 9.8333, cell: [11, 9], moving: true,
      hull: 2, turret: 0, hp: 3, effects: {}, ...rival}],
  });
}

test('take another route to a star when the next tile is a moving rival destination', () => {
  const o = starBesideMovingRival({});
  assert.notEqual(nextBodyDirection(agent()(o), o.me.hull), 1);
});

test('a boosted rival also reserves the destination already in its current move', () => {
  const o = starBesideMovingRival({effects: {boost: 10}});
  assert.notEqual(nextBodyDirection(agent()(o), o.me.hull), 1);
});

test('a stationary rival in the neighboring row leaves the star route available', () => {
  const o = starBesideMovingRival({moving: false, y: 9.5});
  assert.equal(nextBodyDirection(agent()(o), o.me.hull), 1);
});

test('do not reserve a hypothetical second step beyond the rival current destination', () => {
  const o = starBesideMovingRival({y: 8.8333, cell: [11, 8]});
  assert.equal(nextBodyDirection(agent()(o), o.me.hull), 1);
});

test('approach a distant star before reconsidering its moving rival on the next observation', () => {
  const o = starBesideMovingRival({x: 12.5, cell: [12, 9]});
  assert.equal(nextBodyDirection(agent()(o), o.me.hull), 1);
});

const distantCellFixtures = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/distant-rival-destinations.json'), 'utf8'));
for (const fixture of distantCellFixtures) {
  test(`keep the available next step past a distant rival destination at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    const o = structuredClone(fixture.observation);
    assert.equal(nextBodyDirection(agent()(o), o.me.hull), fixture.expected_direction);
  });
}

const selectedStepFixtures = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/selected-rival-step.json'), 'utf8'));
for (const fixture of selectedStepFixtures) {
  const behavior = fixture.tick === 111 ? 'keep an available step away from the reserved tile' :
    fixture.tick === 738 ? 'keep waiting when no selected step enters the reserved tile' :
    fixture.tick === 64 ? 'still reroute a step into a moving rival destination' :
    'queue the counter-shot only once after rerouting';
  test(`${behavior} at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    const out = agent()(structuredClone(fixture.observation));
    assert.deepEqual(JSON.parse(JSON.stringify(out.commands)), fixture.expected_commands);
  });
}

test('fire requires a ready gun even when already lined up', () => {
  const rivals = [{ seat: 2, x: 10.5, y: 7.5, cell: [10, 7], moving: false, turret: 2 }];
  const act = agent();
  const o = snapshot({ me: { fireCd: 1 }, rivals });
  assert(!types(act(o)).includes('fire'));
  o.me.fireCd = 0;
  assert(types(act(o)).includes('fire'));
});

test('do not fire from the destination cell before movement completes', () => {
  const o = snapshot({
    me: { x: 10.5, y: 9.8333, cell: [10, 10], hull: 2, turret: 2, moving: true },
    rivals: [{ seat: 2, x: 11.5, y: 10.5, cell: [11, 10], moving: false, turret: 2 }],
  });
  assert(!types(agent()(o)).includes('fire'));
});

test('the shot uses the destination once the move finishes on the firing tick', () => {
  const o = snapshot({
    me: { x: 10.5, y: 10.1667, cell: [10, 10], hull: 2, turret: 2, moving: true },
    rivals: [{ seat: 2, x: 11.5, y: 10.5, cell: [11, 10], moving: false, turret: 2 }],
  });
  assert.deepEqual(types(agent()(o)), ['fire']);
});

test('a turret turn delays the launch until a later cell is available', () => {
  const o = snapshot({
    me: { x: 10.5, y: 9.8333, cell: [10, 10], hull: 2, turret: 0, moving: true },
    rivals: [{ seat: 2, x: 11.5, y: 10.5, cell: [11, 10], moving: false, turret: 2 }],
  });
  const out = agent()(o);
  assert.deepEqual(types(out), ['aim', 'fire']);
  assert.equal(out.commands[0].dir, 2);
});

test('an already aimed shot can hit before entering a new row', () => {
  const o = snapshot({
    me: { x: 10.5, y: 9.8333, cell: [10, 10], hull: 2, turret: 2, moving: true },
    rivals: [{ seat: 2, x: 11.5, y: 9.5, cell: [11, 9], moving: false, turret: 2 }],
  });
  assert.deepEqual(types(agent()(o)), ['fire']);
});

test('a moving rival can leave its reported cell before the projectile arrives', () => {
  const o = snapshot({
    me: { turret: 2 },
    rivals: [{ seat: 2, x: 11.5, y: 10.1667, cell: [11, 10], moving: true, hull: 0, turret: 2 }],
  });
  const out = agent()(o);
  assert.deepEqual(types(out), ['aim', 'fire']);
  assert.equal(out.commands[0].dir, 1);
});

test('fire after shield while the current move still locks the next body command', () => {
  const o = snapshot({
    me: { x: 11.8333, y: 8.5, cell: [12, 8], moving: true, hull: 1, turret: 4, hp: 2 },
    rivals: [{ seat: 2, x: 12.5, y: 11.5, cell: [12, 11], moving: false, turret: 1 }],
    shells: [[12.5, 9.5, 0, 2]],
    pickups: [['star', 14.5, 8.5]],
  });
  assert.deepEqual(types(agent()(o)), ['skill', 'fire', 'go']);
});

test('an incoming shell can justify fire without a visible tank when shield is cooling', () => {
  const o = snapshot({
    me: { hp: 1, skillCd: 30 }, shells: [[10.5, 7.5, 4, 2]],
    blocks: [[9, 10, 's'], [11, 10, 's'], [10, 11, 's']],
  });
  assert.deepEqual(types(agent()(o)), ['fire']);
});

test('finish moving onto a visible star before making another course change', () => {
  const o = snapshot({
    me: { x: 10.5, y: 8.1667, cell: [10, 7], moving: true, hull: 0 },
    pickups: [['star', 10.5, 7.5]],
  });
  const out = agent()(o);
  assert.equal(out.loadout, 'shield');
  assert(!types(out).some(t => t === 'turn' || t === 'go'));
});

test('with one HP, continue toward the nearer repair when a distant star appears', () => {
  const act = agent();
  const o = snapshot({ me: { hp: 1 }, pickups: [['repair', 16.5, 10.5]] });
  assert.equal(nextBodyDirection(act(o), o.me.hull), 1);
  o.first = false;
  o.tick += 2;
  o.pickups.push(['star', 1.5, 1.5]);
  assert.equal(nextBodyDirection(act(o), o.me.hull), 1);
});

test('with one HP, collect a nearer star before a distant repair', () => {
  const o = snapshot({ me: { hp: 1 }, pickups: [['repair', 16.5, 10.5], ['star', 10.5, 8.5]] });
  assert.equal(nextBodyDirection(agent()(o), o.me.hull), 0);
});

test('compare repair routes around walls instead of their straight-line distance', () => {
  const o = snapshot({
    me: { hp: 1 }, pickups: [['repair', 12.5, 10.5], ['star', 10.5, 4.5]],
    blocks: Array.from({ length: 18 }, (_, y) => [11, y + 1, 's']),
  });
  assert.equal(nextBodyDirection(agent()(o), o.me.hull), 0);
});

test('with two HP, retain the star objective when the repair is beyond four steps', () => {
  const o = snapshot({ me: { hp: 2 }, pickups: [['repair', 16.5, 10.5], ['star', 1.5, 1.5]] });
  assert.equal(nextBodyDirection(agent()(o), o.me.hull), 0);
});

test('leave a close enemy firing lane laterally at one HP while reloading', () => {
  const o = snapshot({
    me: { x: 10.5, y: 7.5, cell: [10, 7], hull: 2, hp: 1, fireCd: 3, skillCd: 30 },
    rivals: [{ seat: 2, x: 10.5, y: 8.5, cell: [10, 8], moving: false, turret: 0 }],
  });
  assert([1, 3].includes(nextBodyDirection(agent()(o), o.me.hull)));
});

function repairInReactionLane(me, blocks = [], rival = {}) {
  return snapshot({
    me: { hp: 1, skillCd: 30, fireCd: 2, hull: 1, ...me },
    rivals: [{ seat: 2, x: 12.5, y: 11.5, cell: [12, 11], moving: false, hull: 2, turret: 2, ...rival }],
    pickups: [['repair', 11.5, 10.5]],
    blocks,
  });
}

test('with one HP, avoid moving into an enemy lane that needs just one turret turn', () => {
  const o = repairInReactionLane({});
  assert.notEqual(nextBodyDirection(agent()(o), o.me.hull), 1);
});

test('a ready shield keeps the nearby repair route available', () => {
  const o = repairInReactionLane({ skillCd: 0 });
  assert.equal(nextBodyDirection(agent()(o), o.me.hull), 1);
});

test('use the repair route when steel blocks the predicted enemy shot', () => {
  const o = repairInReactionLane({}, [[12, 11, 's']], { x: 13.5, y: 12.5, cell: [13, 12] });
  assert.equal(nextBodyDirection(agent()(o), o.me.hull), 1);
});

test('leave a diagonal shell line without spending shield when an exit is fast enough', () => {
  const o = snapshot({ me: { hull: 1 }, shells: [[6.5, 6.5, 3, 2]] });
  const out = agent()(o);
  assert.equal(nextBodyDirection(out, o.me.hull), 1);
  assert(!types(out).includes('skill'));
});

test('a shot approaching behind solid cover does not force a dodge', () => {
  const o = snapshot({ shells: [[9.5, 6.5, 4, 2]], blocks: [[9, 8, 's']], me: { x: 9.5, cell: [9, 10] } });
  const out = agent()(o);
  assert.equal(nextBodyDirection(out, o.me.hull), null);
  assert(!types(out).includes('skill'));
});

test('use shield against an immediate shell when side exits are blocked', () => {
  const o = snapshot({
    me: { hp: 1 }, shells: [[10.5, 9.5, 4, 2]], blocks: [[9, 10, 's'], [11, 10, 's'], [10, 11, 's']],
  });
  assert.equal(types(agent()(o))[0], 'skill');
});

test('shield before a close rival turns to shoot the unfinished move at one HP', () => {
  const o = snapshot({
    me: { x: 12.5, y: 10.8333, cell: [12, 11], moving: true, hull: 2, turret: 6, hp: 1 },
    rivals: [{ seat: 3, x: 13.5, y: 11.8333, cell: [13, 11], moving: true, hull: 0, turret: 7, hp: 3 }],
  });
  assert.equal(types(agent()(o))[0], 'skill');
});

test('shield from a moving rival firing at its next completed cell', () => {
  const o = snapshot({
    me: { x: 9.5, y: 11.8333, cell: [9, 12], moving: true, hull: 2, turret: 1, hp: 1 },
    rivals: [{ seat: 3, x: 10.5, y: 12.1667, cell: [10, 12], moving: true, hull: 2, turret: 6, hp: 1 }],
  });
  assert.equal(types(agent()(o))[0], 'skill');
});

test('save the shield when steel blocks the low-health reaction shot', () => {
  const o = snapshot({
    me: { x: 9.5, y: 11.8333, cell: [9, 12], moving: true, hull: 2, turret: 1, hp: 1 },
    rivals: [{ seat: 3, x: 11.5, y: 12.1667, cell: [11, 12], moving: true, hull: 2, turret: 6, hp: 1 }],
    blocks: [[10, 12, 's'], [10, 11, 's']],
  });
  assert(!types(agent()(o)).includes('skill'));
});

test('save the shield while spawn protection covers an imminent reaction shot', () => {
  const o = snapshot({
    me: { x: 9.5, y: 11.8333, cell: [9, 12], moving: true, hull: 2, turret: 1, hp: 1,
      effects: { spawn_guard: 10 } },
    rivals: [{ seat: 3, x: 10.5, y: 12.1667, cell: [10, 12], moving: true, hull: 2, turret: 6, hp: 1 }],
  });
  assert(!types(agent()(o)).includes('skill'));
});

test('start leaving a bomb cross without queueing a second move', () => {
  const o = snapshot({ me: { hull: 1 }, bombs: [[10.5, 8.5, 6, 3]] });
  const out = agent()(o);
  assert.equal(nextBodyDirection(out, o.me.hull), 1);
  assert.equal(types(out).filter(t => t === 'go').length, 1);
  assert(!types(out).includes('skill'));
});
