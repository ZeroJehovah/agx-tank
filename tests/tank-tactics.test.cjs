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

function hitMemoryWindow() {
  const source = fs.readFileSync(file, 'utf8');
  const api = new vm.Script(source + '\n({act, tracks: () => shellMemoryTracks})').runInNewContext({});
  const observations = JSON.parse(fs.readFileSync(
    path.join(__dirname, 'fixtures/own-hit-memory-observations.json'), 'utf8')).observations;
  return { api, observations };
}

test('retire a visible shell that struck the committed move and was reported as a hit', () => {
  const { api, observations: [before, after, later] } = hitMemoryWindow();
  api.act(before);
  assert(api.tracks().some(s => s.owner === 1));
  api.act(after);
  assert(!api.tracks().some(s => s.owner === 1));
  assert.deepEqual(types(api.act(later)), ['wait']);
});

test('a projected self-contact alone does not erase an occluded shell', () => {
  const { api, observations: [before, after] } = hitMemoryWindow();
  api.act(before);
  after.events = [];
  api.act(after);
  assert(api.tracks().some(s => s.owner === 1));
});

test('a hit from a different owner cannot retire the remembered shell', () => {
  const { api, observations: [before, after] } = hitMemoryWindow();
  api.act(before);
  after.events = [['hit_taken', 0, 1]];
  api.act(after);
  assert(api.tracks().some(s => s.owner === 1));
});

test('a two-point hit does not identify a remembered standard shell', () => {
  const { api, observations: [before, after] } = hitMemoryWindow();
  api.act(before);
  after.events = [['hit_taken', 1, 2]];
  api.act(after);
  assert(api.tracks().some(s => s.owner === 1));
});

test('contact after the committed move ends is insufficient to retire a shell', () => {
  const { api, observations: [before, after] } = hitMemoryWindow();
  before.me.x = 11.8333;
  api.act(before);
  api.act(after);
  assert(api.tracks().some(s => s.owner === 1));
});

test('a previously stationary tank supplies no committed-movement contact', () => {
  const { api, observations: [before, after] } = hitMemoryWindow();
  Object.assign(before.me, {x: 11.5, moving: false});
  api.act(before);
  api.act(after);
  assert(api.tracks().some(s => s.owner === 1));
});

function rememberedBounce({ expiry = false, mapChange = false, me = {} } = {}) {
  const act = agent();
  const o = snapshot({
    me: { x: 14.5, y: 8.5, cell: [14, 8], hp: 1, ammo: 0, skillCd: 80, ...me },
    shells: [[8.5, 10.5, 1, 1]],
    pickups: [['star', 14.5, 8.5]],
    // This single flank blocks sight but leaves the diagonal projectile path open.
    blocks: [[17, 6, 's']],
  });
  o.tick = 1;
  const terrain = o.map;
  act(o);
  o.first = false;
  o.tick = expiry ? 18 : 15;
  o.shells = [];
  delete o.map;
  if (mapChange) {
    o.map = terrain.map((row, y) => y === 3 ? row.slice(0, 3) + 'b' + row.slice(4) : row);
  }
  return { act, o, terrain };
}

test('a remembered shell can return after two border ricochets while occluded', () => {
  const { act, o } = rememberedBounce();
  const out = act(o);
  assert.equal(nextBodyDirection(out, o.me.hull), 0);
  assert(!types(out).includes('skill'));
  assert(!types(out).includes('fire'));
});

test('a missing projectile in clear view is removed from memory', () => {
  const act = agent();
  const o = snapshot({ me: { hp: 1, ammo: 0, skillCd: 80 },
    shells: [[10.5, 6.5, 4, 1]], pickups: [['star', 10.5, 10.5]] });
  act(o);
  o.first = false;
  o.tick += 2;
  o.shells = [];
  delete o.map;
  assert.deepEqual(types(act(o)), ['wait']);
});

test('expired memory does not trigger avoidance', () => {
  const { act, o } = rememberedBounce({ expiry: true });
  assert.deepEqual(types(act(o)), ['wait']);
});

test('a terrain update invalidates uncertain historical paths', () => {
  const { act, o } = rememberedBounce({ mapChange: true });
  assert.deepEqual(types(act(o)), ['wait']);
});

test('existing shield protection suppresses remembered collision cost', () => {
  const { act, o } = rememberedBounce({ me: { shieldHp: 2, effects: { shield: 20 } } });
  assert.deepEqual(types(act(o)), ['wait']);
});

test('remembered threats alone never spend a ready shield', () => {
  const { act, o } = rememberedBounce({ me: { skillCd: 0 } });
  const out = act(o);
  assert.equal(nextBodyDirection(out, o.me.hull), 0);
  assert(!types(out).includes('skill'));
});

test('a new game tick resets the previous game memory', () => {
  const { act, o, terrain } = rememberedBounce();
  o.tick = 0;
  o.first = true;
  o.map = terrain;
  assert.deepEqual(types(act(o)), ['wait']);
});

test('mixed brick and steel corner reflects a diagonal shell on both axes', () => {
  const source = fs.readFileSync(file, 'utf8');
  const step = new vm.Script(source + '\nadvanceMemoryShell').runInNewContext({});
  const o = snapshot({ blocks: [[13, 9, 'b'], [12, 8, 's']] });
  const game = { tile: (x, y) => o.map[y]?.[x] || 's' };
  const shell = { x: 12.5, y: 9.5, dir: 1, bounces: 0 };
  assert(step(game, shell));
  assert(step(game, shell));
  // Referee example: 0c22c6e2, tick 225, shell 65.
  assert.deepEqual(shell, { x: 12.5, y: 9.5, dir: 5, bounces: 1 });
});

test('reacquiring a shell preserves two inferred ricochets and rejects a third', () => {
  const source = fs.readFileSync(file, 'utf8');
  const api = new vm.Script(source + '\n({rememberShells, tracks: () => shellMemoryTracks})').runInNewContext({});
  const o = snapshot({ me: { x: 10.5, y: 6.5, cell: [10, 6] } });
  const game = { map: o.map, tile: (x, y) => o.map[y]?.[x] || 's' };
  // Reduced observed path of a7d463cd shell 170: two border ricochets
  // happen while occluded, followed by three consecutive reobservations.
  for (const [tick, raw] of [
    [1, [13.5, 5.5, 1]], [5, null], [7, null],
    [13, [14.5, 8.5, 5]], [15, [12.5, 10.5, 5]], [17, [10.5, 12.5, 5]],
  ]) {
    game.tick = tick;
    game.shells = raw ? [{ x: raw[0], y: raw[1], dir: raw[2], owner: 2 }] : [];
    api.rememberShells(o.me, game);
    if (tick >= 13) assert.equal(api.tracks()[0].bounces, 2);
  }
  game.tick = 20;
  game.shells = [];
  assert.equal(api.rememberShells(o.me, game).length, 1);
  game.tick = 25;
  assert.equal(api.rememberShells(o.me, game).length, 0);
  assert.equal(api.tracks().length, 0);
});

test('a new unmatched shell has no inferred previous bounces', () => {
  const source = fs.readFileSync(file, 'utf8');
  const api = new vm.Script(source + '\n({rememberShells, tracks: () => shellMemoryTracks})').runInNewContext({});
  const o = snapshot();
  const game = { map: o.map, tile: (x, y) => o.map[y]?.[x] || 's', tick: 1,
    shells: [{ x: 18.5, y: 1.5, dir: 3, owner: 2 }] };
  api.rememberShells(o.me, game);
  assert.equal(api.tracks()[0].bounces, 0);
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
