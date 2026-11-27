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

const queuedReactionInputs = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/queued-reaction-observations.json'), 'utf8'));
const queuedReaction = tick => structuredClone(
  queuedReactionInputs.find(row => row.tick === tick).observation);

test('shield before a visible rival can hit on the third tick of turn and go', () => {
  const out = agent()(queuedReaction(449));
  assert.deepEqual(types(out), ['skill', 'turn', 'go']);
  assert.equal(nextBodyDirection(out, 2), 1);
});

test('a visible diagonal near miss does not trigger the extended shield window', () => {
  // The original game died from a different, hidden shooter. The visible
  // rival's hypothetical diagonal has no sampled contact in this window.
  assert.deepEqual(types(agent()(queuedReaction(605))), ['go']);
});

const discreteReactionInputs = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/discrete-reaction-contact.json'), 'utf8'));
for (const tick of [185, 210]) {
  test(`save the shield before an unreachable diagonal at original tick ${tick}`, () => {
    const o = structuredClone(discreteReactionInputs.find(row => row.tick === tick).observation);
    const out = agent()(o);
    assert(!types(out).includes('skill'));
    assert.equal(nextBodyDirection(out, o.me.hull), 0);
  });
}

test('retain extended protection against a visible shot that can reach the pending move', () => {
  const o = structuredClone(discreteReactionInputs.find(row => row.tick === 746).observation);
  assert.deepEqual(types(agent()(o)), ['skill', 'fire', 'go']);
});

const reactionContact = new vm.Script(fs.readFileSync(file, 'utf8') + '\nreactionCanContact').runInNewContext({});
const diagonalReaction = {x: 0, y: 0, dx: 1, dy: 1, fireAt: 2, lastLaunch: 6, reach: 5};

test('diagonal half-step gaps remain gaps in every rotation', () => {
  for (let rotation = 0; rotation < 4; rotation++) {
    const rotate = (x, y) => {
      for (let i = 0; i < rotation; i++) [x, y] = [-y, x];
      return [x, y];
    };
    const [dx, dy] = rotate(1, 1), ray = {...diagonalReaction, dx, dy};
    assert.equal(reactionContact(...rotate(1, 5 / 3), 3, ray), false);
    assert.equal(reactionContact(...rotate(1, 4 / 3), 3, ray), true);
    assert.equal(reactionContact(...rotate(1.5, 1.5), 3, ray), true);
  }
});

test('a hypothetical turret turn must finish before launch', () => {
  assert.equal(reactionContact(1, 1, 1, diagonalReaction), false);
  assert.equal(reactionContact(1, 1, 2, diagonalReaction), true);
});

test('a completed muzzle window cannot create a later shot at the old position', () => {
  const ray = {...diagonalReaction, fireAt: 1, lastLaunch: 1};
  assert.equal(reactionContact(1, 1, 3, ray), false);
  assert.equal(reactionContact(2.5, 2.5, 3, ray), true);
});

test('terrain clipping ends a hypothetical shot before contact', () => {
  const ray = {...diagonalReaction, fireAt: 1, lastLaunch: 1};
  assert.equal(reactionContact(2.5, 2.5, 3, {...ray, reach: 2}), false);
  assert.equal(reactionContact(2.5, 2.5, 3, {...ray, reach: 2.5}), true);
});

test('exact half-tile separation is not contact but a third of a tile is', () => {
  const ray = {...diagonalReaction, dy: 0, fireAt: 1, lastLaunch: 1};
  assert.equal(reactionContact(1, 0.5, 1, ray), false);
  assert.equal(reactionContact(1, 1 / 3, 1, ray), true);
});

test('save the shield when the next straight command permits an earlier observation', () => {
  const o = queuedReaction(449);
  Object.assign(o.me, {moving: false, x: 14.5, y: 11.5, cell: [14, 11], hull: 1});
  assert.deepEqual(types(agent()(o)), ['go']);
});

test('spawn protection covering the body queue does not spend a shield', () => {
  const o = queuedReaction(449);
  o.me.effects = {spawn_guard: 6};
  assert(!types(agent()(o)).includes('skill'));
});

test('the longer reaction window does not broaden the one-HP trigger', () => {
  const o = queuedReaction(449);
  o.me.hp = 2;
  assert(!types(agent()(o)).includes('skill'));
});

test('a shield still cooling cannot protect a longer body queue immediately', () => {
  const o = queuedReaction(449);
  o.me.skillCd = 1;
  assert(!types(agent()(o)).includes('skill'));
});

function nextBodyDirection(out, heading) {
  for (const c of out.commands) {
    if (c.type === 'go') return heading;
    if (c.type === 'turn') heading = (heading + (c.side === 'right' ? 1 : 3)) % 4;
  }
  return null;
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
