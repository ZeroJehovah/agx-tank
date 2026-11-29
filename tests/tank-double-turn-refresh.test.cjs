const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {test} = require('node:test');
const {validate} = require('../tools/check-tank-trace.cjs');
const {shotAt} = require('../tools/audit-tank-fire-cooldown.cjs');
const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/double-turn-refresh.json')));
const input = () => structuredClone(fixture.observation);
const plain = x => JSON.parse(JSON.stringify(x));
const api = () => new vm.Script(source + '\n({act,TankKit,refreshBeforeDoubleTurn})').runInNewContext({});
const reverse = () => structuredClone(fixture.parent.commands);
function apply(o, commands = reverse()) {
  const kit = api(), out = {commands:structuredClone(commands), speech:['hold']};
  kit.TankKit.step(o, (me, rivals, game) => kit.refreshBeforeDoubleTurn(me, rivals, game, out));
  validate(out, o.first); return plain(out);
}

test('reobserve the real 09:05 long-turn window without spending the shield', () => {
  const out = plain(api().act(input())); validate(out, false);
  assert.deepEqual(out, fixture.expected);
});

test('keep a current fire and speech before dropping the two turns', () => {
  const o = input(), commands = [{type:'fire'}, ...reverse()], out = apply(o, commands);
  assert.deepEqual(out.commands, [{type:'fire'}]);
  assert.deepEqual(out.speech, ['hold']);
  assert.deepEqual(shotAt(o, out), shotAt(o, {commands}));
});

test('retain a two-command aim/fire prefix at its original launch tick', () => {
  const o = input(), commands = [{type:'aim', dir:4}, {type:'fire'}, ...reverse()];
  const out = apply(o, commands);
  assert.deepEqual(out.commands, commands.slice(0, 2));
  assert.deepEqual(shotAt(o, out), shotAt(o, {commands}));
});

test('two left turns also leave the body on the fourth-tick lane', () => {
  const commands = [{type:'turn', side:'left'}, {type:'turn', side:'left'}, {type:'go'}];
  assert.deepEqual(apply(input(), commands).commands, []);
});

for (const [name, mutate] of [
  ['two HP', o => {o.me.hp = 2;}],
  ['a cooling shield', o => {o.me.skillCd = 1;}],
  ['active shield capacity', o => {o.me.shieldHp = 1; o.me.effects.shield = 5;}],
  ['four ticks of spawn protection', o => {o.me.effects.spawn_guard = 4;}],
  ['boost', o => {o.me.effects.boost = 10;}],
  ['one remaining movement tick', o => {o.me.x = 10.8333;}],
  ['a stationary body', o => {o.me.x = 10.5; o.me.moving = false;}],
  ['no visible rivals', o => {o.rivals = [];}],
  ['a turret pointing away', o => {o.rivals[0].turret = 4;}],
  ['another skill', o => {o.me.skill = 'repair';}],
]) test(`retain the about-face with ${name}`, () => {
  const o = input(); mutate(o);
  assert.deepEqual(apply(o).commands, reverse());
});

test('three protected ticks still allow a fourth-tick refresh', () => {
  const o = input(); o.me.effects.spawn_guard = 3;
  assert.deepEqual(apply(o).commands, []);
});

test('an intervening brick stops the current turret ray', () => {
  const o = input(), row = o.map[8].split(''); row[10] = 'b'; o.map[8] = row.join('');
  assert.deepEqual(apply(o).commands, reverse());
});

for (const [name, commands] of [
  ['a single turn', [{type:'turn', side:'right'}, {type:'go'}]],
  ['no turn', [{type:'go'}]],
  ['turns that cancel', [{type:'turn', side:'right'}, {type:'turn', side:'left'}, {type:'go'}]],
  ['a wait', [{type:'wait'}]],
  ['an existing skill', [{type:'skill'}, ...reverse()]],
  ['three gun commands', [{type:'aim', dir:4}, {type:'aim', dir:4}, {type:'fire'}, ...reverse()]],
  ['a gun command after the body', [...reverse(), {type:'fire'}]],
]) test(`preserve ${name}`, () => {
  assert.deepEqual(apply(input(), commands).commands, commands);
});

test('a conditional new callback can use the ready shield against a newly visible shell', () => {
  // This is a constructed observation at the predicted extra callback, not a new match.
  const o = input(); o.tick = 232;
  Object.assign(o.me, {x:10.5, y:6.5, moving:false});
  o.rivals[0].effects.boost = 10; o.shells = [[10.5, 9.5, 0, 0]];
  const out = plain(api().act(o)); validate(out, false);
  assert.equal(out.commands[0].type, 'skill');
});
