const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {test} = require('node:test');
const {validate} = require('../tools/check-tank-trace.cjs');
const {shotAt} = require('../tools/audit-tank-fire-cooldown.cjs');
const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/aligned-third-tick-refresh.json')));
const input = () => structuredClone(fixture.observation);
const plain = x => JSON.parse(JSON.stringify(x));
const api = () => new vm.Script(source + '\n({act,TankKit,refreshBeforeAlignedThirdTick})').runInNewContext({});
function apply(o, commands = [{type:'go'}]) {
  const out = {commands:structuredClone(commands),speech:[]}, kit = api();
  kit.TankKit.step(o,(me,rivals,game) => kit.refreshBeforeAlignedThirdTick(me,rivals,game,out));
  validate(out,o.first); return plain(out);
}

test('reobserve in the 02:00 third-tick lane without adding a shield', () => {
  const out = plain(api().act(input())); validate(out,false);
  assert.deepEqual(out,fixture.expected);
});

test('preserve an existing current-tick fire while removing the future body suffix', () => {
  const o = input(), commands = [{type:'fire'},{type:'turn',side:'left'},{type:'go'}];
  const out = apply(o,commands);
  assert.deepEqual(out.commands,[{type:'fire'}]);
  assert.deepEqual(shotAt(o,out),shotAt(o,{commands}));
});

test('keep the original single aim and speech while refreshing', () => {
  const out = apply(input(),[{type:'aim',dir:4},{type:'go'}]);
  assert.deepEqual(out.commands,[{type:'aim',dir:4}]);
});

for (const [name, mutate] of [
  ['two HP',o => {o.me.hp=2;}],
  ['active shield',o => {o.me.shieldHp=1;o.me.effects.shield=5;}],
  ['guard includes the third tick',o => {o.me.effects.spawn_guard=3;}],
  ['one movement tick remains',o => {o.me.x=10.8333;}],
  ['stationary body',o => {o.me.moving=false;o.me.x=10.5;}],
  ['turret points away',o => {o.rivals[0].turret=4;}],
  ['no visible rivals',o => {o.rivals=[];}],
]) test(`keep the queued body for ${name}`,() => {
  const o=input();mutate(o);assert.deepEqual(apply(o).commands,[{type:'go'}]);
});

test('preserve an already queued skill', () => {
  const commands=[{type:'skill'},{type:'go'}];
  assert.deepEqual(apply(input(),commands).commands,commands);
});

test('a cooling shield does not prevent an earlier observation', () => {
  const o=input();o.me.skillCd=1;
  assert.deepEqual(apply(o).commands,[]);
});

test('retain both gun commands while removing the future body suffix', () => {
  const o=input();
  const commands=[{type:'aim',dir:1},{type:'fire'},{type:'go'}];
  const out=apply(o,commands);
  assert.deepEqual(out.commands,commands.slice(0,2));
  assert.deepEqual(shotAt(o,out),shotAt(o,{commands}));
});

test('preserve a gun command placed after the body', () => {
  const commands=[{type:'go'},{type:'fire'}];
  assert.deepEqual(apply(input(),commands).commands,commands);
});

test('keep a wait that already asks for a new observation', () => {
  const commands=[{type:'wait'}];
  assert.deepEqual(apply(input(),commands).commands,commands);
});
