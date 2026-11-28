const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {shotAt} = require('../tools/audit-tank-fire-cooldown.cjs');
const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/next-tick-shield.json'), 'utf8'));
const copy = value => JSON.parse(JSON.stringify(value));
const api = () => new vm.Script(source + '\n({act, TankKit, queueNextTickShield})').runInNewContext({});
const snapshot = () => structuredClone(fixture.observation);
function apply(o, commands = [{type: 'go'}]) {
  const kit = api();
  let out;
  kit.TankKit.step(o, (me, rivals, game) => {
    out = {commands: structuredClone(commands), speech: []};
    kit.queueNextTickShield(me, rivals, game, out);
  });
  return copy(out);
}
function open(o) {
  o.map = Array.from({length: 21}, (_, y) => Array.from({length: 21}, (_, x) =>
    x === 0 || x === 20 || y === 0 || y === 20 ? 's' : '.').join(''));
  return o;
}

test('queue a shield before the recorded next-tick fatal shot at 16:40:483', () => {
  const out = copy(api().act(snapshot()));
  assert.deepEqual(out, fixture.expected);
  assert.deepEqual(out.commands.slice(2), fixture.before.commands);
  assert.equal(fixture.observation.me.skillCd, 1);
  assert.equal(fixture.observation.me.fireCd, 3);
});

test('retain a ready first-tick shot and share shield with next body readiness', () => {
  const o = snapshot();
  o.me.fireCd = 0;
  o.me.turret = 4;
  const before = {commands: [{type: 'fire'}, {type: 'go'}], speech: []};
  const out = apply(o, before.commands);
  assert.deepEqual(out.commands, [{type: 'fire'}, {type: 'skill'}, {type: 'go'}]);
  assert.deepEqual(shotAt(o, before), shotAt(o, out));
});

test('use an existing aim as the cooldown delay without replacing its heading', () => {
  const o = snapshot();
  const out = apply(o, [{type: 'aim', dir: 4}]);
  assert.deepEqual(out.commands, [{type: 'aim', dir: 4}, {type: 'skill'}]);
});

test('do not displace an aim-and-fire interception already using both gun ticks', () => {
  const o = snapshot();
  o.me.fireCd = 1;
  const commands = [{type: 'aim', dir: 4}, {type: 'fire'}, {type: 'go'}];
  assert.deepEqual(apply(o, commands).commands, commands);
});

test('keep the original turns before the selected go command', () => {
  const o = snapshot();
  const commands = [{type: 'turn', side: 'right'}, {type: 'go'}];
  const out = apply(o, commands);
  assert.deepEqual(out.commands.slice(2), commands);
  assert.equal(out.commands[1].type, 'skill');
});

test('protect a visible shell reaching the planned tank position next tick', () => {
  const o = open(snapshot());
  o.rivals = [];
  o.shells = [[7.5, 12.5, 0, 2]];
  assert.deepEqual(apply(o).commands, [{type: 'aim', dir: 5}, {type: 'skill'}, {type: 'go'}]);
});

test('retain the first interception and protect a second next-tick incoming shell', () => {
  const o = open(snapshot());
  o.rivals = [];
  o.me.fireCd = 0;
  o.me.turret = 2;
  o.shells = [[7.5, 12.5, 0, 2], [9.5, 10.5, 6, 1]];
  assert.deepEqual(apply(o, [{type: 'fire'}, {type: 'go'}]).commands,
    [{type: 'fire'}, {type: 'skill'}, {type: 'go'}]);
});

test('a preserved current-tick interception can precede the delayed shield', () => {
  const o = open(snapshot());
  o.rivals = [];
  o.me.fireCd = 0;
  o.me.turret = 2;
  o.shells = [[7.5, 12.5, 0, 2], [8.5, 10.5, 6, 1]];
  assert.deepEqual(apply(o, [{type: 'fire'}, {type: 'go'}]).commands,
    [{type: 'fire'}, {type: 'skill'}, {type: 'go'}]);
});

test('do not queue a skill after an unprotected current-tick shell contact', () => {
  const o = open(snapshot());
  o.rivals = [];
  o.shells = [[7.5, 11.5, 0, 2]];
  assert.deepEqual(apply(o).commands, [{type: 'go'}]);
});

test('protect the next-tick bomb fuse without postponing the escape command', () => {
  const o = open(snapshot());
  o.rivals = [];
  o.bombs = [[7.5, 10.5, 2, 1]];
  assert.deepEqual(apply(o).commands, [{type: 'aim', dir: 5}, {type: 'skill'}, {type: 'go'}]);
});

test('do not pretend a next-tick skill can protect a current-tick explosion', () => {
  const o = open(snapshot());
  o.rivals = [];
  o.bombs = [[7.5, 10.5, 1, 1]];
  assert.deepEqual(apply(o).commands, [{type: 'go'}]);
});

test('skip when spawn protection covers next tick and permit its last current tick', () => {
  const protectedView = snapshot();
  protectedView.me.effects = {spawn_guard: 2};
  assert.deepEqual(apply(protectedView).commands, [{type: 'go'}]);
  protectedView.me.effects.spawn_guard = 1;
  assert.equal(apply(protectedView).commands[1].type, 'skill');
});

for (const [name, fields] of [['stationary body', {moving: false}], ['longer cooldown', {skillCd: 2}],
  ['two HP', {hp: 2}], ['existing shield', {shieldHp: 1}], ['another ability', {skill: 'repair'}]]) {
  test(`retain the original packet with ${name}`, () => {
    const o = snapshot();
    Object.assign(o.me, fields);
    assert.deepEqual(apply(o).commands, [{type: 'go'}]);
  });
}

test('leave an unthreatened move unchanged', () => {
  const o = snapshot();
  o.rivals = [];
  assert.deepEqual(apply(o).commands, [{type: 'go'}]);
});
