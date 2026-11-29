const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {validate} = require('../tools/check-tank-trace.cjs');
const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/fast-own-return.json')));
const moving = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/fast-own-return-moving-rival.json')));
const input = () => structuredClone(fixture.observation);
const plain = x => JSON.parse(JSON.stringify(x));
const api = () => new vm.Script(source + '\n({act,TankKit,skipFastOwnReturn,possibleShots:()=>ownPossibleShots})').runInNewContext({});
function apply(o = input(), commands = fixture.parent_action.commands, extra = {}) {
  const kit = api(), out = {commands: structuredClone(commands), speech: [], ...extra};
  kit.TankKit.step(o, (me, rivals, game) => kit.skipFastOwnReturn(me, rivals, game, out));
  validate(out, o.first);
  return plain(out);
}

test('the legal 19:15 three-HP window retains aim and cancels the unprotected self-return shot', () => {
  const out = plain(api().act(input()));
  validate(out, false);
  assert.deepEqual(out, fixture.expected);
});

test('a canceled shot never seeds a possible own launch', () => {
  const kit = api();
  kit.act(input());
  assert.deepEqual(plain(kit.possibleShots()), []);
});

test('the legal moving-rival attack at 19:20 tick 107 keeps its shot', () => {
  const out = plain(api().act(structuredClone(moving.observation)));
  validate(out, false);
  assert.deepEqual(out, moving.expected);
});

test('all HP levels reject this return against the still shielded rival', () => {
  for (const hp of [1, 2, 3]) {
    const o = input(); o.me.hp = hp;
    assert.deepEqual(apply(o), fixture.expected);
  }
});

test('a ready or recovering but unused shield does not protect a one-HP shot', () => {
  for (const skillCd of [0, 3, 4, 88, 120]) {
    const o = input(); Object.assign(o.me, {hp: 1, skillCd}); o.rivals[0].effects = {};
    assert.deepEqual(apply(o), fixture.expected);
  }
});

test('higher HP keeps attacking an unshielded stationary target', () => {
  for (const hp of [2, 3]) {
    const o = input(); o.me.hp = hp; o.rivals[0].effects = {};
    assert.deepEqual(apply(o), fixture.parent_action);
  }
});

test('a shield expiring before projected target contact retains the higher-HP shot', () => {
  const o = input(); o.rivals[0].effects.shield = 1;
  assert.deepEqual(apply(o), fixture.parent_action);
});

test('the last target shield tick still qualifies for the higher-HP guard', () => {
  const o = input(); o.rivals[0].effects.shield = 2;
  assert.deepEqual(apply(o), fixture.expected);
});

test('a rival already moving along the outgoing ray retains its attacking priority', () => {
  const o = input(); Object.assign(o.rivals[0], {moving: true, y: 8.1667, hull: 2});
  assert.deepEqual(apply(o), fixture.parent_action);
});

test('existing shield capacity preserves its original protected attack', () => {
  const o = input(); o.me.shieldHp = 1; o.me.effects.shield = 1;
  assert.deepEqual(apply(o), fixture.parent_action);
});

test('current spawn protection leaves its packet intact', () => {
  const o = input(); o.me.effects.spawn_guard = 1;
  assert.deepEqual(apply(o), fixture.parent_action);
});

test('boosted own motion retains the existing handling', () => {
  const o = input(); o.me.effects.boost = 2;
  assert.deepEqual(apply(o), fixture.parent_action);
});

test('a visible enemy shell preserves the existing interception priority', () => {
  const o = input(); o.shells = [[10.5, 8.5, 4, 2]];
  assert.deepEqual(apply(o), fixture.parent_action);
});

test('a visible own shell preserves the existing shell handling', () => {
  const o = input(); o.shells = [[10.5, 8.5, 1, 3]];
  assert.deepEqual(apply(o), fixture.parent_action);
});

test('body commands preserve both movement and the firing schedule', () => {
  for (const body of [{type: 'go'}, {type: 'turn', side: 'left'}, {type: 'wait'}]) {
    const commands = [...fixture.parent_action.commands, body];
    assert.deepEqual(apply(input(), commands).commands, commands);
  }
});

test('a skill prefix keeps priority over optional shot cancellation', () => {
  const commands = [{type: 'skill'}, {type: 'fire'}];
  assert.deepEqual(apply(input(), commands).commands, commands);
});

test('cooling or empty guns retain their existing resource handling', () => {
  for (const update of [{fireCd: 1}, {ammo: 0}]) {
    const o = input(); Object.assign(o.me, update);
    assert.deepEqual(apply(o), fixture.parent_action);
  }
});

test('a brick consumes the hypothetical shell instead of returning it', () => {
  const o = input(), row = o.map[7].split('');
  assert.equal(row[11], 's'); row[11] = 'b'; o.map[7] = row.join('');
  assert.deepEqual(apply(o), fixture.parent_action);
});

test('a clear cardinal shot remains available', () => {
  const commands = [{type: 'fire'}];
  assert.deepEqual(apply(input(), commands).commands, commands);
});

test('an already aligned short return may leave a legal empty packet', () => {
  const o = input(); Object.assign(o.me, {x: 9.5, y: 9.5, moving: false, turret: 1});
  assert.deepEqual(apply(o, [{type: 'fire'}]).commands, []);
});

test('canceling an optional shot preserves first-packet loadout and speech', () => {
  const o = input(); o.first = true;
  assert.deepEqual(apply(o, fixture.parent_action.commands, {loadout: 'shield', speech: ['继续争星']}),
    {...fixture.expected, loadout: 'shield', speech: ['继续争星']});
});

test('another loadout keeps its existing protection policy', () => {
  const o = input(); o.me.skill = 'repair';
  assert.deepEqual(apply(o), fixture.parent_action);
});

function applyBlockedWait(o,commands) {
  const kit=api(),out={commands:structuredClone(commands),speech:[]};
  kit.TankKit.step(o,(me,rivals,game)=>{
    game.retreatGoalIntent={blockedCentral:true};
    kit.skipFastOwnReturn(me,rivals,game,out);
  });
  validate(out,o.first);return plain(out);
}

test('the blocked-center shot return guard preserves its queued body wait',()=>{
  const o=input();o.me.hp=2;
  const commands=[...fixture.parent_action.commands,{type:'wait'}];
  assert.deepEqual(applyBlockedWait(o,commands).commands,[...fixture.expected.commands,{type:'wait'}]);
  const aligned=input();Object.assign(aligned.me,{x:9.5,y:9.5,moving:false,turret:1,hp:2});
  assert.deepEqual(applyBlockedWait(aligned,[{type:'fire'},{type:'wait'}]).commands,[{type:'wait'}]);
});

test('a blocked-center wait keeps current shield and visible-shell priorities',()=>{
  const commands=[...fixture.parent_action.commands,{type:'wait'}];
  const protectedInput=input();protectedInput.me.shieldHp=1;protectedInput.me.effects.shield=1;
  assert.deepEqual(applyBlockedWait(protectedInput,commands).commands,commands);
  const incoming=input();incoming.shells=[[10.5,8.5,4,2]];
  assert.deepEqual(applyBlockedWait(incoming,commands).commands,commands);
});

test('the blocked-center marker does not widen the guard to turn or go packets',()=>{
  for(const body of [{type:'go'},{type:'turn',side:'left'}]) {
    const commands=[...fixture.parent_action.commands,body];
    assert.deepEqual(applyBlockedWait(input(),commands).commands,commands);
  }
});
