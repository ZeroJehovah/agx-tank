const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { shotAt } = require('../tools/audit-tank-fire-cooldown.cjs');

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
      hp: 3, ammo: 4, fireCd: 0, skillCd: 0, shieldHp: 0, deaths:0, lives:3, effects: {}, ...me,
    },
    rivals, shells, pickups, bombs, board: [], events: [],
  };
}

const types = out => Array.from(out.commands, c => c.type);

function nearbyStarTurnSnapshot(options = {}) {
  return snapshot({pickups: [['star', 9.5, 9.5]], ...options,
    me: {hull: 3, turret: 6, skillCd: 30, deaths: 0, lives: 3, ...options.me}});
}

test('start an equally short nearby star route without an initial turn at two or three HP', () => {
  for (const hp of [2, 3]) {
    const out = agent()(nearbyStarTurnSnapshot({me: {hp}}));
    assert.deepEqual(types(out), ['go']);
  }
});

test('choose the forward first step of an equally short diagonal star route in every heading', () => {
  const headings = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  for (let hull = 0; hull < 4; hull++) {
    const forward = headings[hull], left = headings[(hull + 3) % 4];
    const pickups = [['star', 10.5 + forward[0] + left[0], 10.5 + forward[1] + left[1]]];
    assert.deepEqual(types(agent()(nearbyStarTurnSnapshot({me: {hull}, pickups}))), ['go']);
  }
});

test('keep the one-HP nearby star route and its original initial turn', () => {
  assert.deepEqual(types(agent()(nearbyStarTurnSnapshot({me: {hp: 1}}))), ['turn', 'go']);
});

test('compare nearby star routes from the committed destination while still moving', () => {
  const o = nearbyStarTurnSnapshot({me: {x: 11.1667, moving: true}});
  assert.deepEqual(types(agent()(o)), ['go']);
});

test('keep the original first step for a star more than four moves away', () => {
  const out = agent()(nearbyStarTurnSnapshot({pickups: [['star', 8.5, 7.5]]}));
  assert.deepEqual(JSON.parse(JSON.stringify(out.commands)), [{type: 'turn', side: 'right'}, {type: 'go'}]);
});

test('do not prefer a longer star route merely because its first step needs no turn', () => {
  const out = agent()(nearbyStarTurnSnapshot({pickups: [['star', 10.5, 9.5], ['star', 8.5, 10.5]]}));
  assert.deepEqual(JSON.parse(JSON.stringify(out.commands)), [{type: 'turn', side: 'right'}, {type: 'go'}]);
});

test('keep the nearby repair route ahead of the new star turn preference', () => {
  const out = agent()(nearbyStarTurnSnapshot({me: {hp: 2}, pickups: [['repair', 9.5, 9.5], ['star', 8.5, 10.5]]}));
  assert.deepEqual(JSON.parse(JSON.stringify(out.commands)), [{type: 'turn', side: 'right'}, {type: 'go'}]);
});

test('keep the empty-magazine ammo route without applying the star tie preference', () => {
  const out = agent()(nearbyStarTurnSnapshot({me: {ammo: 0}, pickups: [['ammo', 9.5, 9.5]]}));
  assert.deepEqual(JSON.parse(JSON.stringify(out.commands)), [{type: 'turn', side: 'right'}, {type: 'go'}]);
});

test('wait when the committed destination already holds the visible star', () => {
  const out = agent()(nearbyStarTurnSnapshot({pickups: [['star', 10.5, 10.5]]}));
  assert.deepEqual(types(out), ['wait']);
});

test('turn around a wall instead of using the blocked forward star exit', () => {
  const out = agent()(nearbyStarTurnSnapshot({blocks: [[9, 10, 's']]}));
  assert.deepEqual(JSON.parse(JSON.stringify(out.commands)), [{type: 'turn', side: 'right'}, {type: 'go'}]);
});

test('keep a known bomb footprint out of the faster first-step preference', () => {
  const out = agent()(nearbyStarTurnSnapshot({bombs: [[7.5, 10.5, 6, 1]]}));
  assert.deepEqual(JSON.parse(JSON.stringify(out.commands)), [{type: 'turn', side: 'right'}, {type: 'go'}]);
});

test('do not route through a reserved forward cell while reducing star turns', () => {
  const choose = new vm.Script(fs.readFileSync(file, 'utf8') + `
    o => {let result;TankKit.step(o,(me,rivals,game)=>{
      result=nearStarRoute(me,game,new Set(['9,10']),rivals);
    });return result;}`).runInNewContext({});
  assert.deepEqual(JSON.parse(JSON.stringify(choose(nearbyStarTurnSnapshot()))), {dir: 0, steps: 2});
});

test('preserve the immediate interception and original route when a shell threatens the step', () => {
  const o = nearbyStarTurnSnapshot({shells: [[8.5, 10.5, 2, 1]]});
  const out = agent()(o);
  assert.deepEqual(types(out), ['fire', 'turn', 'go']);
  assert.deepEqual(shotAt(o, out), {tick: 70, dir: 6, life: 0, observation_tick: 70});
});

test('keep the original star route when the fewer-turn exit increases current aim exposure', () => {
  const rival = {seat: 1, x: 9.5, y: 13.5, cell: [9, 13], moving: false,
    hull: 0, turret: 0, hp: 3, effects: {}};
  const out = agent()(nearbyStarTurnSnapshot({rivals: [rival]}));
  assert.deepEqual(JSON.parse(JSON.stringify(out.commands)), [{type: 'turn', side: 'right'}, {type: 'go'}]);
});

test('skip an equally short first step into a rival committed destination', () => {
  const rival = {seat: 1, x: 9.5, y: 11.1667, cell: [9, 11], moving: true,
    hull: 0, turret: 4, hp: 3, effects: {}};
  const choose = new vm.Script(fs.readFileSync(file, 'utf8') + `
    o => {let result;TankKit.step(o,(me,rivals,game)=>{
      result=nearStarRoute(me,game,new Set(['9,11']),rivals);
    });return result;}`).runInNewContext({});
  assert.deepEqual(JSON.parse(JSON.stringify(choose(nearbyStarTurnSnapshot({rivals: [rival]})))), {dir: 0, steps: 2});
});

const contactFixtures = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/intercept-contact-phase.json'), 'utf8'));
for (const fixture of contactFixtures) {
  test(`fire before the incoming shell contacts the tank at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    const out = agent()(structuredClone(fixture.observation));
    assert.deepEqual(JSON.parse(JSON.stringify(out.commands)), fixture.expected);
  });
}

function immediateIntercept(observation) {
  const choose = new vm.Script(fs.readFileSync(file, 'utf8') + `
    o => {
      let choice;
      TankKit.step(o, (me, rivals, game) => {
        choice = interceptShot(me, game, shellRays(me, game), null, rivals);
      });
      return choice;
    }`).runInNewContext({});
  return JSON.parse(JSON.stringify(choose(observation)));
}

test('a half-tile gap leaves time for an aligned interception in all cardinal directions', () => {
  for (const [dx, dy, dir] of [[0, -1, 0], [1, 0, 2], [0, 1, 4], [-1, 0, 6]]) {
    const o = snapshot({me: {turret: dir, skillCd: 30},
      shells: [[10.5 + dx, 10.5 + dy, (dir + 4) % 8, 1]]});
    assert.deepEqual(immediateIntercept(o), {dir, elapsed: 1});
  }
});

test('first-half-step tank contact is too early for an interception', () => {
  const o = snapshot({me: {turret: 6, skillCd: 30}, shells: [[10, 10.5, 2, 1]]});
  assert.equal(immediateIntercept(o), null);
});

test('moving into a first-half-step contact does not make a simultaneous clash safe', () => {
  const o = snapshot({me: {x: 10.1667, cell: [9, 10], moving: true,
    hull: 3, turret: 6, skillCd: 30}, shells: [[9.5, 10.5, 2, 1]]});
  assert.equal(immediateIntercept(o), null);
});

test('an immediate threat cannot wait a tick for the turret to turn', () => {
  const o = snapshot({me: {turret: 2, skillCd: 30}, shells: [[9.5, 10.5, 2, 1]]});
  assert.equal(immediateIntercept(o), null);
});

test('a ray passing exactly half a tile away is not a tank-contact threat', () => {
  const o = snapshot({me: {turret: 6, skillCd: 30}, shells: [[9.5, 10, 2, 1]]});
  assert.equal(immediateIntercept(o), null);
});

const interceptFixtures = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/committed-move-intercept.json'), 'utf8'));
for (const fixture of interceptFixtures) {
  test(`turn and fire before the committed movement is hit at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    const out = agent()(structuredClone(fixture.observation));
    assert.deepEqual(JSON.parse(JSON.stringify(out.commands.slice(0, 2))),
      [{type: 'aim', dir: fixture.direction}, {type: 'fire'}]);
    assert.equal(types(out).filter(type => type === 'fire').length, 1);
    assert.deepEqual(types(out).slice(2), [],'the current move completes before choosing a new body step');
    assert.deepEqual(shotAt(fixture.observation,out),shotAt(fixture.observation,
      {commands:[{type:'aim',dir:fixture.direction},{type:'fire'}]}));
  });
}

function committedThreat(me = {}, shells = [[10.5, 9.5, 4, 1]]) {
  return snapshot({
    me: {x: 10.5, y: 10.8333, cell: [10, 11], moving: true, hull: 2,
      turret: 1, hp: 1, skillCd: 60, ...me},
    shells, pickups: [['star', 10.5, 14.5]],
  });
}

test('use the free turret tick to intercept before the committed step completes', () => {
  const out = agent()(committedThreat());
  assert.deepEqual(types(out), ['aim', 'fire']);
  assert.equal(out.commands[0].dir, 0);
});

test('retain an aligned interception without adding an aim command', () => {
  assert.deepEqual(types(agent()(committedThreat({turret: 0}))), ['fire']);
});

test('do not fire an interception with no ammo or cooldown beyond the next tick', () => {
  for (const me of [{ammo: 0}, {fireCd: 2}])
    assert(!types(agent()(committedThreat(me))).includes('fire'));
});

test('do not delay a stationary body command to add a turret turn', () => {
  assert.deepEqual(types(agent()(committedThreat({moving: false, y: 11.5}))), ['go']);
});

test('fire alongside the next body command after the last movement tick', () => {
  const out = agent()(committedThreat({y: 11.1667}));
  assert.deepEqual(types(out), ['aim', 'fire', 'go']);
  assert.equal(out.commands[0].dir, 0);
});

test('turn and fire after the final movement tick before the recorded fatal hit', () => {
  const fixture = JSON.parse(fs.readFileSync(
    path.join(__dirname, 'fixtures/intercept-last-tick.json'), 'utf8'));
  assert.deepEqual(JSON.parse(JSON.stringify(agent()(fixture.observation).commands)), fixture.expected);
});

test('a current-tick impact is too early for a last-tick turret turn', () => {
  const out = agent()(committedThreat({y: 11.1667}, [[10.5, 10.5, 4, 1]]));
  assert.deepEqual(types(out), ['go']);
});

test('a last-tick interception still requires usable ammunition and cooldown', () => {
  for (const me of [{ammo: 0}, {fireCd: 2}]) {
    const out = agent()(committedThreat({y: 11.1667, ...me}));
    assert(!types(out).includes('fire'));
  }
});

test('a last-tick own shell cannot be stopped by firing at it', () => {
  const out = agent()(committedThreat({y: 11.1667}, [[10.5, 9.5, 4, 0]]));
  assert(!types(out).includes('fire'));
});

const cooldownInterceptFixtures = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/intercept-cooldown.json'), 'utf8'));
for (const fixture of cooldownInterceptFixtures) {
  test(`aim before cooldown ends to intercept at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    const out = agent()(structuredClone(fixture.observation));
    assert.deepEqual(JSON.parse(JSON.stringify(out.commands.slice(0, 2))), fixture.expected.slice(0, 2));
    assert.deepEqual(shotAt(fixture.observation, out), shotAt(fixture.observation, {commands: fixture.expected}));
    const expected=fixture.expected_with_current_one_hp_refresh||fixture.expected_with_two_hp_refresh||fixture.expected;
    assert.deepEqual(JSON.parse(JSON.stringify(out.commands)),expected);
  });
}

test('use the final cooldown tick for aiming with one or two movement ticks left', () => {
  for (const y of [10.8333, 11.1667]) {
    const out = agent()(committedThreat({y, fireCd: 1}));
    assert.deepEqual(JSON.parse(JSON.stringify(out.commands)),
      y===10.8333?[{type:'aim',dir:0},{type:'fire'}]:[{type:'aim',dir:0},{type:'fire'},{type:'go'}]);
    assert.deepEqual(shotAt(committedThreat({y,fireCd:1}),out),
      {tick:71,dir:0,life:0,observation_tick:70});
  }
});

test('a cooling aligned gun cannot fire on the current tick', () => {
  const out = agent()(committedThreat({turret: 0, fireCd: 1}));
  assert.deepEqual(types(out), []);
});

test('cooldown aiming does not delay departure from a stationary position', () => {
  const out = agent()(committedThreat({moving: false, y: 11.5, fireCd: 1}));
  assert.deepEqual(types(out), ['go']);
});

test('a cooling gun cannot intercept a shell hitting before its next-tick shot', () => {
  const out = agent()(committedThreat({y: 11.1667, fireCd: 1}, [[10.5, 10.5, 4, 1]]));
  assert.deepEqual(types(out), ['go']);
});

test('cooldown aiming still excludes own shells and prefers a ready shield', () => {
  assert(!types(agent()(committedThreat({fireCd: 1}, [[10.5, 9.5, 4, 0]]))).includes('fire'));
  const out = agent()(committedThreat({fireCd: 1, skillCd: 0}));
  assert.equal(out.commands[0].type, 'skill');
  assert(!types(out).includes('fire'));
});

test('intercept a visible shell that catches the selected next step', () => {
  // Aim and fire still fit during the current step. The gun intercepts the
  // incoming shell before the new body-ready observation chooses its route.
  const out = agent()(committedThreat({}, [[10.5, 8.5, 4, 1]]));
  assert.deepEqual(types(out), ['aim', 'fire']);
  assert.equal(out.commands[0].dir, 0);
});

const plannedPathFixtures = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/intercept-planned-path.json'), 'utf8'));
for (const fixture of plannedPathFixtures) {
  test(`check the queued-path interception at ${fixture.job.slice(0, 8)}:${fixture.tick}`, () => {
    const out = agent()(structuredClone(fixture.observation));
    const expected = fixture.direction === null ? fixture.body :
      [{type: 'aim', dir: fixture.direction}, {type: 'fire'}, ...fixture.body];
    if (fixture.direction === null) assert.deepEqual(JSON.parse(JSON.stringify(out.commands)),
      fixture.expected_with_current_one_hp_refresh||expected);
    else {
      // The score route may choose another exit; the interception must keep
      // its direction and execution tick before that next body step.
      assert.deepEqual(JSON.parse(JSON.stringify(out.commands.slice(0, 2))), expected.slice(0, 2));
      assert.deepEqual(shotAt(fixture.observation, out), shotAt(fixture.observation, {commands: expected}));
      if(fixture.expected_with_current_one_hp_refresh)
        assert.deepEqual(JSON.parse(JSON.stringify(out.commands)),fixture.expected_with_current_one_hp_refresh);
      else assert.equal(types(out).filter(type => type === 'go').length, 1);
    }
  });
}

test('a route that leaves the incoming lane does not need the delayed interception', () => {
  const o = committedThreat({}, [[10.5, 6.5, 4, 1]]);
  const choose = new vm.Script(fs.readFileSync(file, 'utf8') + `
    o => {
      let shot;
      TankKit.step(o, (me, rivals, game) => {
        shot = interceptShot(me, game, shellRays(me, game), 1, rivals);
      });
      return shot;
    }`).runInNewContext({});
  assert.equal(choose(o), null);
});

test('a boosted stationary rival is not guaranteed to consume an incoming shell', () => {
  const o = structuredClone(plannedPathFixtures.find(f => f.direction === null).observation);
  o.rivals.find(r => r.seat === 3).effects.boost = 10;
  assert.deepEqual(types(agent()(o)).slice(0, 2), ['aim', 'fire']);
});

test('an invulnerable rival is not assumed to stop the incoming shell', () => {
  const o = structuredClone(plannedPathFixtures.find(f => f.direction === null).observation);
  o.rivals.find(r => r.seat === 3).effects.spawn_guard = 10;
  assert.deepEqual(types(agent()(o)).slice(0, 2), ['aim', 'fire']);
});

test('a rival committed to the current-tick contact can consume the shell', () => {
  const fixture = plannedPathFixtures.find(f => f.direction === null);
  const o = structuredClone(fixture.observation);
  Object.assign(o.rivals.find(r => r.seat === 3),
    {x: 9.1667, hull: 1, moving: true});
  assert.deepEqual(JSON.parse(JSON.stringify(agent()(o).commands)), []);
});

test('a rival already moving away cannot be treated as a certain blocker', () => {
  const o = structuredClone(plannedPathFixtures.find(f => f.direction === null).observation);
  Object.assign(o.rivals.find(r => r.seat === 3),
    {x: 9.8333, hull: 1, moving: true});
  assert.deepEqual(types(agent()(o)).slice(0, 2), ['aim', 'fire']);
});

test('a same-owner tank is not used as a guaranteed shell blocker', () => {
  const o = structuredClone(plannedPathFixtures.find(f => f.direction === null).observation);
  o.rivals.find(r => r.seat === 3).seat = 2;
  o.shells.find(s => s[3] === 0)[3] = 2;
  assert.deepEqual(types(agent()(o)).slice(0, 2), ['aim', 'fire']);
});

test('an owned shell cannot be canceled by another owned shell', () => {
  assert(!types(agent()(committedThreat({}, [[10.5, 9.5, 4, 0]]))).includes('fire'));
});

test('spawn protection keeps the new interception from spending a shot', () => {
  assert(!types(agent()(committedThreat({effects: {spawn_guard: 10}}))).includes('fire'));
});

test('a ready shield retains priority over the new interception', () => {
  const out = agent()(committedThreat({skillCd: 0}));
  assert.equal(out.commands[0].type, 'skill');
  assert(!types(out).includes('fire'));
});

test('do not aim or fire after the visible threat is already canceled this tick', () => {
  const fixture = JSON.parse(fs.readFileSync(
    path.join(__dirname, 'fixtures/visible-clash-before-aim.json'), 'utf8'));
  const commands = types(agent()(fixture.observation));
  assert(commands.includes('go'));
  assert(!commands.includes('aim') && !commands.includes('fire'));
});

function crossingShells({me = {}, rivals = [], shells, blocks = []} = {}) {
  return snapshot({
    me: {x: 9.1667, y: 8.5, cell: [8, 8], moving: true, hull: 3,
      turret: 7, hp: 2, skillCd: 96, ...me},
    rivals, shells: shells || [[8.5, 8.5, 3, 0], [10.5, 10.5, 7, 1]], blocks,
  });
}

function canceledShells(o) {
  const probe = new vm.Script(fs.readFileSync(file, 'utf8') + `
    o => {
      let indices;
      TankKit.step(o, (me, rivals, game) => {
        const shells = shellRays(me, game);
        const canceled = visibleClashesDuringAim(me, rivals, shells);
        indices = shells.flatMap((s, i) => canceled.has(s) ? [i] : []);
      });
      return indices;
    }`).runInNewContext({});
  return Array.from(probe(o));
}

test('existing different-owner shells overlap before the next-tick shot', () => {
  assert.deepEqual(canceledShells(crossingShells()), [0, 1]);
});

test('same-owner projectiles do not protect against the incoming shell', () => {
  assert.deepEqual(canceledShells(crossingShells({
    shells: [[8.5, 8.5, 3, 1], [10.5, 10.5, 7, 1]],
  })), []);
});

test('a half-tile separation is insufficient for existing shells to cancel', () => {
  assert.deepEqual(canceledShells(crossingShells({
    shells: [[8.5, 8.5, 3, 0], [10.5, 11, 7, 1]],
  })), []);
});

test('a wall before the intersection invalidates the predicted cancellation', () => {
  assert.deepEqual(canceledShells(crossingShells({blocks: [[9, 9, 's']]})), []);
});

test('contact with our committed path makes a projected shell pair ambiguous', () => {
  assert.deepEqual(canceledShells(crossingShells({
    me: {x: 9.5, y: 8.8333, cell: [9, 9], hull: 2},
  })), []);
});

test('a visible rival able to fire into the pair prevents relying on cancellation', () => {
  assert.deepEqual(canceledShells(crossingShells({
    rivals: [{seat: 2, x: 11.5, y: 9.5, cell: [11, 9], moving: false,
      hull: 0, turret: 0, hp: 3, effects: {}}],
  })), []);
});

test('an earlier third-shell intersection leaves the original threat unresolved', () => {
  const canceled = canceledShells(crossingShells({
    shells: [[8.5, 8.5, 3, 0], [10.5, 10.5, 7, 1], [9.5, 9.5, 7, 2]],
  }));
  assert(!canceled.includes(1));
});

test('an intersection after the turn tick does not cancel the interception', () => {
  assert.deepEqual(canceledShells(crossingShells({
    shells: [[7.5, 7.5, 3, 0], [10.5, 10.5, 7, 1]],
  })), []);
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

test('aim head-on when the diagonal interception would miss by half a tile', () => {
  const o = snapshot({
    me: { x: 8.1667, y: 18.5, cell: [7, 18], moving: true, hull: 3, turret: 0, skillCd: 41 },
    rivals: [{ seat: 2, x: 3.5, y: 18.5, cell: [3, 18], moving: false, hull: 1,
      turret: 0, hp: 3, effects: { spawn_guard: 14 } }],
    shells: [[5.5, 18.5, 2, 2]],
  });
  const out = agent()(o);
  assert.deepEqual(types(out), ['aim', 'fire']);
  assert.equal(out.commands[0].dir, 6);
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

test('shield against our own returning shell when it cannot be dodged', () => {
  const o = snapshot({
    me: { hp: 1 }, shells: [[11.5, 9.5, 5, 0]],
    blocks: [[9, 10, 's'], [10, 11, 's']],
  });
  assert.equal(types(agent()(o))[0], 'skill');
});

test('do not attempt to intercept a shell with the same owner', () => {
  const o = snapshot({
    me: { hp: 1, skillCd: 30, hull: 2, turret: 1 }, shells: [[12.5, 8.5, 5, 0]],
    blocks: [[9, 10, 's'], [10, 11, 's']],
  });
  assert(!types(agent()(o)).includes('fire'));
  o.shells[0][3] = 2;
  assert(types(agent()(o)).includes('fire'));
});

test('our outgoing shell does not spend shield or change the pickup route', () => {
  const o = snapshot({
    me: { hp: 1, hull: 1 }, shells: [[11.5, 9.5, 1, 0]], pickups: [['star', 12.5, 10.5]],
  });
  const out = agent()(o);
  assert.equal(nextBodyDirection(out, o.me.hull), 1);
  assert(!types(out).includes('skill'));
});

test('pause the next step before crossing our own returning diagonal shell', () => {
  const o = snapshot({
    me: { x: 12.1667, y: 10.5, cell: [11, 10], moving: true, hull: 3, hp: 1, skillCd: 12 },
    shells: [[14.5, 14.5, 7, 0]], pickups: [['star', 10.5, 10.5]],
  });
  assert.equal(nextBodyDirection(agent()(o), o.me.hull), null);
});

test('diagonal shots can pass a single corner wall in every rotation', () => {
  for (const [dx, dy, dir] of [[1, -1, 1], [1, 1, 3], [-1, 1, 5], [-1, -1, 7]]) {
    for (const block of [[10 + dx, 10, 's'], [10, 10 + dy, 's']]) {
      const o = snapshot({
        me: { turret: dir, skillCd: 30 }, blocks: [block],
        rivals: [{ seat: 2, x: 10.5 + dx * 2, y: 10.5 + dy * 2,
          cell: [10 + dx * 2, 10 + dy * 2], moving: false, turret: dir }],
      });
      assert(types(agent()(o)).includes('fire'), `direction ${dir}, wall ${block}`);
    }
  }
});

test('two corner walls block a diagonal shot in every rotation', () => {
  for (const [dx, dy, dir] of [[1, -1, 1], [1, 1, 3], [-1, 1, 5], [-1, -1, 7]]) {
    const o = snapshot({
      me: { turret: dir, skillCd: 30 }, blocks: [[10 + dx, 10, 's'], [10, 10 + dy, 's']],
      rivals: [{ seat: 2, x: 10.5 + dx * 2, y: 10.5 + dy * 2,
        cell: [10 + dx * 2, 10 + dy * 2], moving: false, turret: dir }],
    });
    assert(!types(agent()(o)).includes('fire'), `direction ${dir}`);
  }
});

test('do not treat a wall beside the shell corner as protection for the next move', () => {
  const o = snapshot({
    me: { x: 16.5, y: 4.1667, cell: [16, 3], moving: true, hull: 0, hp: 1, skillCd: 11 },
    shells: [[11.5, 7.5, 1, 0]], pickups: [['star', 16.5, 2.5]], blocks: [[15, 4, 'b']],
  });
  assert.equal(nextBodyDirection(agent()(o), o.me.hull), null);
});

test('shield when our tank overlaps the end of a shot just before a wall', () => {
  const o = snapshot({
    me: { x: 15.5, y: 16.1667, cell: [15, 16], moving: true, hull: 2, turret: 2,
      hp: 1, fireCd: 2 },
    rivals: [{ seat: 3, x: 17.5, y: 14.5, cell: [17, 14], moving: false,
      hull: 0, turret: 5, hp: 3 }],
    blocks: [[14, 17, 's']], pickups: [['star', 15.5, 18.5]],
  });
  assert.equal(types(agent()(o))[0], 'skill');
});

test('the end of a reaction ray threatens only tanks within contact radius', () => {
  const exposure = new vm.Script(fs.readFileSync(file, 'utf8') + '\nreactionExposure').runInNewContext({});
  const rays = [{ x: 17.5, y: 14.5, dx: -1, dy: 1, norm: 2, reach: 2,
    fireAt: 1, lastLaunch: 6, confidence: 1 }];
  assert(exposure(15.5, 16.8333, 2, rays) > 0);
  assert.equal(exposure(15.5, 17.3333, 2, rays), 0);
  assert.equal(exposure(15.5, 16.8333, 1, rays), 0);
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
