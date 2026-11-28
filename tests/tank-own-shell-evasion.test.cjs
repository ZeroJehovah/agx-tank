const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {test} = require('node:test');
const {shotAt} = require('../tools/audit-tank-fire-cooldown.cjs');
const source = fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/own-shell-evasion.json')));
const snapshot = () => structuredClone(fixture.observation);
const plain = value => JSON.parse(JSON.stringify(value));
const api = () => new vm.Script(source+'\n({act,TankKit,evadeOwnShell})').runInNewContext({});
function apply(o, commands = fixture.parent.commands) {
  const kit=api();let out;
  kit.TankKit.step(o,(me,rivals,game)=>{
    out={commands:structuredClone(commands),speech:[]};
    kit.evadeOwnShell(me,rivals,game,out);
  });
  return plain(out);
}
function block(o,x,y) {
  const row=[...o.map[y]];row[x]='s';o.map[y]=row.join('');return o;
}

test('continue the committed east move before the original own-shell contact at 20:40:770',()=>{
  assert.deepEqual(plain(api().act(snapshot())),fixture.expected);
});

test('strict route comparison leaves the normal defensive risk calculation intact',()=>{
  const inspect=new vm.Script(source+`\no=>{let result;TankKit.step(o,(me,rivals,game)=>{
    const shells=shellRays(me,game,rivals),blasts=blastZones(game);
    result={normal:risk(me,1,shells,[],blasts),route:risk(me,1,shells,[],blasts,[],true)};
  });return result;}`).runInNewContext({});
  const r=plain(inspect(snapshot()));
  assert(r.normal.hpLoss>0);
  assert.equal(r.route.hpLoss,0);
  assert(r.route.cost>0);
});

test('preserve an original current-tick fire prefix and its launch direction',()=>{
  const o=snapshot(),commands=[{type:'fire'},...fixture.parent.commands];
  const out=apply(o,commands);
  assert.deepEqual(out.commands,[{type:'fire'},{type:'go'}]);
  assert.deepEqual(shotAt(o,{commands}),shotAt(o,out));
});

test('keep a two-gun interception packet with its original body timing',()=>{
  const commands=[{type:'aim',dir:4},{type:'fire'},...fixture.parent.commands];
  assert.deepEqual(apply(snapshot(),commands).commands,commands);
});

test('keep a packet that already queues protection',()=>{
  const commands=[{type:'skill'},...fixture.parent.commands];
  assert.deepEqual(apply(snapshot(),commands).commands,commands);
});

for(const [name,mutate] of [
  ['active shield',o=>{o.me.shieldHp=1;o.me.effects.shield=2;}],
  ['spawn protection',o=>{o.me.effects.spawn_guard=1;}],
  ['boosted movement',o=>{o.me.effects.boost=10;}],
  ['enemy-owned shell',o=>{o.shells.forEach(s=>{if(s[3]===o.me.seat)s[3]=2;});}],
  ['own shell blocked before contact',o=>block(o,9,10)],
]) test(`${name} keeps the original body packet`,()=>{
  const o=snapshot();mutate(o);assert.deepEqual(apply(o),fixture.parent);
});

test('keep the original step when the only projected safe exit is steel',()=>{
  assert.deepEqual(apply(block(snapshot(),12,8)),fixture.parent);
});

test('respect a visible rival currently occupying the escape cell',()=>{
  const o=snapshot();o.rivals.push({seat:1,x:12.5,y:8.5,cell:[12,8],moving:false,
    hull:0,turret:0,hp:3,effects:{}});
  assert.deepEqual(apply(o),fixture.parent);
});

test('respect a moving rival already committed to the escape cell',()=>{
  const o=snapshot();o.rivals.push({seat:1,x:11.8333,y:8.5,cell:[11,8],moving:true,
    hull:1,turret:0,hp:3,effects:{}});
  assert.deepEqual(apply(o),fixture.parent);
});

test('require an exit without another projected hard shell contact',()=>{
  const o=snapshot();o.shells.push([12.5,4.5,4,1]);
  assert.deepEqual(apply(o),fixture.parent);
});

test('retain the body packet while the current cell is in a known bomb cross',()=>{
  const o=snapshot();o.bombs=[[11.5,8.5,3,3]];
  assert.deepEqual(apply(o),fixture.parent);
});

test('leave a wait and an already safe straight step unchanged',()=>{
  for(const commands of [[{type:'wait'}],[{type:'go'}]])
    assert.deepEqual(apply(snapshot(),commands).commands,commands);
});
