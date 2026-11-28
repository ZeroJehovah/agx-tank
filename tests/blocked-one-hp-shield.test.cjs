const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const source = fs.readFileSync(process.env.TANK_POLICY_SOURCE || path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/blocked-one-hp-shield.json'), 'utf8'));
const run = o => JSON.parse(JSON.stringify(new vm.Script(source + '\nact').runInNewContext({})(o)));
for (const f of fixtures) {
  test(`shield after legal occupancy rejection at ${f.job.slice(0, 8)}:${f.tick}`, () => {
    assert.deepEqual(run(structuredClone(f.observation)).commands, f.expected);
  });
}

for (const [name, mutate] of [
  ['without a rejected move', o => { o.events = []; }],
  ['after hitting terrain', o => { o.events = [['rejected', 'go', 'blocked_tile']]; }],
  ['after a rejected cannon command', o => { o.events = [['rejected', 'fire', 'blocked_tank']]; }],
  ['with two HP', o => { o.me.hp = 2; }],
  ['during shield cooldown', o => { o.me.skillCd = 1; }],
  ['during a committed move', o => { o.me.moving = true; o.me.y = 12.1667; o.me.cell = [10, 12]; }],
  ['with an existing shield', o => { o.me.shieldHp = 1; o.me.effects = {shield: 8}; }],
  ['with spawn protection', o => { o.me.effects = {spawn_guard: 2}; }],
  ['with a different loadout', o => { o.me.skill = 'repair'; }],
]) {
  test(`leave the original action ${name}`, () => {
    const o = structuredClone(fixtures[0].observation); mutate(o);
    assert(!run(o).commands.some(c => c.type === 'skill'));
  });
}

test('do not displace an available distant shot to add the fallback shield', () => {
  const o = structuredClone(fixtures[0].observation);
  o.map = Array.from({length: 21}, (_, y) => Array.from({length: 21}, (_, x) =>
    x === 0 || x === 20 || y === 0 || y === 20 ? 's' : '.').join(''));
  Object.assign(o.me, {x: 10.5, y: 10.5, cell: [10, 10], hull: 0, turret: 0});
  o.rivals = [{seat: 1, x: 10.5, y: 4.5, cell: [10, 4], moving: false, hull: 0, turret: 0, hp: 3, effects: {}}];
  o.pickups = []; o.shells = []; o.bombs = [];
  const commands = run(o).commands;
  assert(commands.some(c => c.type === 'fire'));
  assert(!commands.some(c => c.type === 'skill'));
});

test('do not retain a rejection after the event list clears', () => {
  const act = new vm.Script(source + '\nact').runInNewContext({});
  const o = structuredClone(fixtures[0].observation);
  assert(act(o).commands.some(c => c.type === 'skill'));
  o.tick += 2; o.events = [];
  assert(!act(o).commands.some(c => c.type === 'skill'));
});
