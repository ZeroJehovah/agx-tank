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
  test(`retain the existing route choice near a distant rival destination at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    const o = structuredClone(fixture.observation);
    const out = agent()(o);
    assert.equal(nextBodyDirection(out, o.me.hull), fixture.expected_direction);
    if (fixture.expected_commands) assert.deepEqual(JSON.parse(JSON.stringify(out.commands)), fixture.expected_commands);
  });
}

test('a pre-existing geometry wait does not trigger a destination replan', () => {
  const fixture = distantCellFixtures.find(f => f.tick === 219);
  const code = fs.readFileSync(file, 'utf8') + `
    const planningPasses = [];
    const originalIdle = onIdle;
    onIdle = (me, rivals, game, avoid = false) => {
      planningPasses.push(avoid);
      return originalIdle(me, rivals, game, avoid);
    };
    ({act, planningPasses});`;
  const api = new vm.Script(code).runInNewContext({});
  assert.deepEqual(JSON.parse(JSON.stringify(api.act(structuredClone(fixture.observation)).commands)), [{type:'wait'}]);
  assert.deepEqual(Array.from(api.planningPasses), [false]);
});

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

