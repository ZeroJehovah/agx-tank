const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {validate} = require('../tools/check-tank-trace.cjs');
const {shotAt} = require('../tools/audit-tank-fire-cooldown.cjs');
const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/two-hp-body-refresh.json')));
const plain = x => JSON.parse(JSON.stringify(x));
const input = () => structuredClone(fixture.observation);
const api = () => new vm.Script(source + '\n({act,TankKit,refreshTwoHpBody,motion,recordRetreatStep,steps:()=>retreatSteps})').runInNewContext({});
const body = [{type:'turn',side:'right'},{type:'go'}];
function apply(o=input(), commands=body, extra={}) {
  const out={commands:structuredClone(commands),speech:[],...extra},kit=api();
  kit.TankKit.step(o,(me,rivals,game)=>kit.refreshTwoHpBody(me,rivals,game,out));
  validate(out,o.first);return plain(out);
}
function openInput() {
  const o=input();o.rivals=[];
  o.map=Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>
    x===0||y===0||x===20||y===20?'s':'.').join(''));
  return o;
}

test('the legal 19:10 two-HP packet asks for a new observation without using shield',()=>{
  const out=plain(api().act(input()));validate(out,false);
  assert.deepEqual(out,fixture.expected);
});

test('the current move is identical until the first possible new body tick',()=>{
  const kit=api(),o=input(),original=plain(kit.motion(o.me,1,3)),deferred=plain(kit.motion(o.me,null,3));
  assert.deepEqual(original.slice(0,5),deferred.slice(0,5));
  assert.deepEqual(deferred[4],[12.5,10.5]);
  const before=structuredClone(o.me);apply(o);assert.deepEqual(o.me,before);
});

test('the two-HP refresh is useful on every remaining life',()=>{
  for(const lives of [1,2,3]) {const o=input();o.me.lives=lives;assert.deepEqual(apply(o).commands,[]);}
});

test('refreshing does not require spending or recovering shield cooldown now',()=>{
  for(const skillCd of [0,1,2,3,80,120]) {const o=input();o.me.skillCd=skillCd;assert.deepEqual(apply(o).commands,[]);}
});

test('preserve a current fire and its launch time before the deferred body',()=>{
  const o=input(),commands=[{type:'fire'},...body],out=apply(o,commands);
  assert.deepEqual(out.commands,[{type:'fire'}]);
  assert.deepEqual(shotAt(o,out),shotAt(o,{commands}));
});

test('both original gun commands finish before the body-ready observation',()=>{
  const o=input(),commands=[{type:'aim',dir:7},{type:'fire'},...body],out=apply(o,commands);
  assert.deepEqual(out.commands,commands.slice(0,2));
  assert.deepEqual(shotAt(o,out),shotAt(o,{commands}));
});

test('a wait also occupies the body queue until the move finishes',()=>{
  assert.deepEqual(apply(input(),[{type:'wait'}]).commands,[]);
});

test('speech and the first-packet loadout are retained',()=>{
  const o=input();o.first=true;
  assert.deepEqual(apply(o,body,{speech:['继续争星'],loadout:'shield'}),
    {commands:[],speech:['继续争星'],loadout:'shield'});
});

for(const [name,change] of [
  ['one HP keeps the existing one-HP flow',o=>{o.me.hp=1;}],
  ['three HP keeps the original planning',o=>{o.me.hp=3;}],
  ['current shield capacity',o=>{o.me.shieldHp=1;o.me.effects.shield=3;}],
  ['protection covers the third frame',o=>{o.me.effects.spawn_guard=3;}],
  ['boosted motion',o=>{o.me.effects.boost=2;}],
  ['one movement tick remains',o=>{o.me.y=10.8333;}],
  ['the body is already stationary',o=>{o.me.moving=false;o.me.y=10.5;}],
  ['another loadout',o=>{o.me.skill='repair';}],
  ['the visible turret points away',o=>{o.rivals[0].turret=0;}],
  ['no visible threat',o=>{o.rivals=[];}],
]) test(`retain the original body for ${name}`,()=>{
  const o=input();change(o);assert.deepEqual(apply(o).commands,body);
});

test('protection ending before the third frame still permits an earlier observation',()=>{
  const o=input();o.me.effects.spawn_guard=2;
  assert.deepEqual(apply(o).commands,[]);
});

test('an original skill keeps its existing priority and schedule',()=>{
  const commands=[{type:'skill'},...body];
  assert.deepEqual(apply(input(),commands).commands,commands);
});

test('a third gun command would delay the body-ready callback and is retained',()=>{
  const commands=[{type:'aim',dir:7},{type:'fire'},{type:'bomb'},...body];
  assert.deepEqual(apply(input(),commands).commands,commands);
});

test('a gun after the body is not promoted to an earlier launch',()=>{
  const commands=[{type:'go'},{type:'fire'}];
  assert.deepEqual(apply(input(),commands).commands,commands);
});

test('an already empty packet needs no change',()=>{
  assert.deepEqual(apply(input(),[]).commands,[]);
});

test('a visible third-frame projectile triggers refresh without inventing a rival',()=>{
  const o=openInput();o.shells=[[9.5,10.5,2,1]];o.me.skillCd=80;
  assert.deepEqual(apply(o).commands,[]);
});

test('a brick consumes that projectile before the committed destination',()=>{
  const o=openInput();o.shells=[[9.5,10.5,2,1]];
  const row=o.map[10].split('');row[11]='b';o.map[10]=row.join('');
  assert.deepEqual(apply(o).commands,body);
});

test('a visible own-shell reflection can threaten the end of the current move',()=>{
  const o=openInput();o.shells=[[13.5,9.5,1,0]];
  const row=o.map[8].split('');row[14]='s';o.map[8]=row.join('');
  assert.deepEqual(apply(o).commands,[]);
});

test('a known fuse-three blast can be reconsidered when cooldown finishes',()=>{
  const o=openInput();o.bombs=[[12.5,10.5,3,1]];o.me.skillCd=2;
  assert.deepEqual(apply(o).commands,[]);
  const next=structuredClone(o);next.tick+=2;
  Object.assign(next.me,{x:12.5,y:10.5,moving:false,skillCd:0});next.bombs[0][2]=1;
  const out=plain(api().act(next));validate(out,false);
  assert.equal(out.commands[0].type,'skill');
});

test('the existing one-HP response can shield at a representative body-ready observation',()=>{
  const o=openInput();o.tick+=2;
  Object.assign(o.me,{x:12.5,y:10.5,moving:false,hp:1,skillCd:0});
  o.rivals=[{seat:1,x:13.5,y:10.5,cell:[13,10],moving:false,hull:3,turret:6,hp:3,effects:{}}];
  const out=plain(api().act(o));validate(out,false);
  assert.equal(out.commands[0].type,'skill');
});

test('a canceled retreat proposal is not recorded, but a freshly returned go is',()=>{
  const kit=api(),o=input();o.me.skillCd=40;
  Object.assign(o.rivals[0],{x:11.5,y:9.5,cell:[11,9],turret:3});
  const out={commands:structuredClone(body),speech:[]};
  kit.TankKit.step(o,(me,rivals,game)=>{
    game.retreatRequested=true;kit.refreshTwoHpBody(me,rivals,game,out);
    kit.recordRetreatStep(me,rivals,game,out);
  });
  assert.deepEqual(plain(kit.steps()),[]);
  const next=structuredClone(o);next.tick+=2;
  Object.assign(next.me,{x:12.5,y:10.5,moving:false,skillCd:38});
  const issued={commands:[{type:'turn',side:'right'},{type:'turn',side:'right'},{type:'go'}],speech:[]};
  kit.TankKit.step(next,(me,rivals,game)=>{
    game.retreatRequested=true;kit.refreshTwoHpBody(me,rivals,game,issued);
    kit.recordRetreatStep(me,rivals,game,issued);
  });
  const steps=plain(kit.steps());assert.equal(steps.length,1);
  assert.deepEqual(steps[0].origin,[12,10]);assert.deepEqual(steps[0].exit,[12,11]);
});
