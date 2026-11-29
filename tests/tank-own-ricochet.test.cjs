const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/own-ricochet-path.json')));
const agent = () => new vm.Script(source + '\nact').runInNewContext({});
const plain = x => JSON.parse(JSON.stringify(x));
function routeObservation(f) {
  const o = structuredClone(f.observation);
  // Preserve the eastbound intention in this route-specific test with a
  // nearby legal repair. The recorded distant-repair input is tested below.
  if (f.job.startsWith('c651fdcf')) o.pickups.push(['repair', 15.5, 11.5]);
  return o;
}
for (const f of fixtures) {
  test(`${f.already_canceled ? 'keep moving after a visible clash' : 'avoid committing toward an own ricochet'} on a selected route at ${f.job.slice(0,8)}:${f.tick}`, () => {
    assert.deepEqual(plain(agent()(routeObservation(f)).commands), f.expected);
  });
}

test('the recorded two-HP input now moves north without entering the eastbound own-ricochet path', () => {
  const f = fixtures.find(f => f.job.startsWith('c651fdcf'));
  assert.deepEqual(plain(agent()(structuredClone(f.observation)).commands), [{type: 'go'}]);
  const inspect = new vm.Script(source + `
    o => {
      let result;
      TankKit.step(o, (me, rivals, game) => {
        const shells = shellRays(me, game, rivals);
        result = {north:risk(me,0,shells,[],{bombs:[]}),east:risk(me,1,shells,[],{bombs:[]})};
      });
      return result;
    }`).runInNewContext({});
  const result = plain(inspect(structuredClone(f.observation)));
  assert.equal(result.north.cost, 0);
  assert(result.east.cost > result.north.cost);
  assert.equal(result.north.hpLoss, 0);
});

test('future reflection affects route cost without asserting damage or firing a shield', () => {
  const f = fixtures.find(f => f.job.startsWith('3cf1a54e'));
  const inspect = new vm.Script(source + `
    o => {
      let result;
      TankKit.step(o, (me, rivals, game) => {
        const shells = shellRays(me, game, rivals);
        const a = risk(me, 0, shells, [], {bombs: []});
        const b = risk(me, 0, shells.map(s => ({...s, ricochet: []})), [], {bombs: []});
        result = {a, b};
      });
      return result;
    }`).runInNewContext({});
  const {a, b} = plain(inspect(structuredClone(f.observation)));
  assert(a.cost > b.cost);
  assert.equal(a.hpLoss, b.hpLoss);
  assert.equal(a.firstHit, b.firstHit);
  assert(!agent()(structuredClone(f.observation)).commands.some(c => c.type === 'skill'));
});

test('enemy-owned reflections are outside this own-shell route heuristic', () => {
  const f = fixtures.find(f => f.job.startsWith('c651fdcf'));
  const o = routeObservation(f);
  o.shells[0][3] = (o.me.seat + 1) % 4;
  assert.deepEqual(plain(agent()(o).commands), f.previous);
});

test('a brick absorbs the diagonal ray instead of generating a reflection', () => {
  const f = fixtures.find(f => f.job.startsWith('c651fdcf'));
  const o = routeObservation(f);
  o.map = o.map.map(row => row.replaceAll('s', 'b'));
  assert.deepEqual(plain(agent()(o).commands), f.previous);
});

function canceledSet(me, rivals, rays) {
  const check = new vm.Script(source + '\n(me,rivals,rays) => ownShellsCanceledNow(me,rivals,rays).size').runInNewContext({});
  return check(me, rivals, rays);
}
function firstHalfPair() {
  return [
    {x: 9.5, y: 11.5, dx: 1, dy: 1, owner: 0, samples: 6, ricochet: [null, [10, 12]]},
    {x: 10.5, y: 12.5, dx: -1, dy: -1, owner: 1, samples: 6, ricochet: []},
  ];
}
test('only an isolated current-first-half overlap suppresses the projected return', () => {
  const me = {seat: 0, x: 1.5, y: 1.5};
  assert.equal(canceledSet(me, [], firstHalfPair()), 1);
  const same = firstHalfPair(); same[1].owner = 0;
  assert.equal(canceledSet(me, [], same), 0);
  const gap = firstHalfPair(); gap[1].x += 0.5;
  assert.equal(canceledSet(me, [], gap), 0);
  const blocked = firstHalfPair(); blocked[1].samples = 0;
  assert.equal(canceledSet(me, [], blocked), 0);
});
test('nearby tanks or a third colliding shell keep the uncertain route hazard', () => {
  const me = {seat: 0, x: 1.5, y: 1.5};
  assert.equal(canceledSet(me, [{x: 10, y: 13.8}], firstHalfPair()), 0);
  assert.equal(canceledSet({...me, x: 10, y: 13.8}, [], firstHalfPair()), 0);
  const rays = firstHalfPair();
  rays.push({x: 10, y: 11.5, dx: 0, dy: 1, owner: 2, samples: 6, ricochet: []});
  assert.equal(canceledSet(me, [], rays), 0);
});

test('projection stops at a second possible bounce and at a head-on steel wall', () => {
  const run = new vm.Script(source + '\n(game,s) => { const ok=advanceOwnRicochet(game,s);return {ok,s}; }').runInNewContext({});
  const game = {tile: (x,y) => x === 2 ? 's' : '.'};
  const first = plain(run(game, {x: 1.5, y: 1.5, dir: 1, bounces: 0}));
  assert(first.ok); assert.equal(first.s.dir, 7); assert.equal(first.s.bounces, 1);
  assert.equal(run(game, {x: 1.5, y: 1.5, dir: 1, bounces: 1}).ok, false);
  assert.equal(run(game, {x: 1.5, y: 1.5, dir: 2, bounces: 0}).ok, false);
});
