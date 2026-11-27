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

test('finish moving onto a visible star before making another course change', () => {
  const o = snapshot({
    me: { x: 10.5, y: 8.1667, cell: [10, 7], moving: true, hull: 0 },
    pickups: [['star', 10.5, 7.5]],
  });
  const out = agent()(o);
  assert.equal(out.loadout, 'shield');
  assert(!types(out).some(t => t === 'turn' || t === 'go'));
});

test('leave a close enemy firing lane laterally at one HP while reloading', () => {
  const o = snapshot({
    me: { x: 10.5, y: 7.5, cell: [10, 7], hull: 2, hp: 1, fireCd: 3, skillCd: 30 },
    rivals: [{ seat: 2, x: 10.5, y: 8.5, cell: [10, 8], moving: false, turret: 0 }],
  });
  assert([1, 3].includes(nextBodyDirection(agent()(o), o.me.hull)));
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

test('start leaving a bomb cross without queueing a second move', () => {
  const o = snapshot({ me: { hull: 1 }, bombs: [[10.5, 8.5, 6, 3]] });
  const out = agent()(o);
  assert.equal(nextBodyDirection(out, o.me.hull), 1);
  assert.equal(types(out).filter(t => t === 'go').length, 1);
  assert(!types(out).includes('skill'));
});
