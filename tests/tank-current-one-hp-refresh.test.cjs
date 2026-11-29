const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {validate}=require('../tools/check-tank-trace.cjs');
const {shotAt}=require('../tools/audit-tank-fire-cooldown.cjs');
const {skillAt}=require('../tools/audit-tank-shield-resources.cjs');
const fixture=require('./fixtures/current-one-hp-refresh.json');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const plain=x=>JSON.parse(JSON.stringify(x));
const input=()=>structuredClone(fixture.cases[0].observation);
const api=()=>new vm.Script(source+'\n({act,TankKit,refreshOneHpBody,motion,committedMove})').runInNewContext({});
function apply(o=input(),commands=[{type:'go'}],extra={}){
  const out={commands:structuredClone(commands),speech:[],...extra},kit=api();
  kit.TankKit.step(o,(me,rivals,game)=>kit.refreshOneHpBody(me,rivals,game,out));
  validate(out,o.first);return plain(out);
}
function drive(o,state){
  const invoke=new vm.Script(source+`\n(o,state)=>{
    retreatMemory=state.retreatMemory;retreatSteps=state.retreatSteps;retreatGoalMemory=state.retreatGoalMemory;
    recentRivalGuardMemory.clear();for(const [seat,value] of state.rivalHistory)recentRivalGuardMemory.set(seat,value);
    return act(o);
  }`).runInNewContext({});
  const out=plain(invoke(structuredClone(o),structuredClone(state)));validate(out,o.first);return out;
}

for(const c of fixture.cases)test(`request the body-ready view instead of the real ${c.tick}-tick blind body suffix`,()=>{
  assert.deepEqual(drive(c.observation,c.state).commands,[]);
});

test('absence of a currently visible enemy or shell still permits the earlier view',()=>{
  const o=input();assert.deepEqual(o.rivals,[]);assert.deepEqual(o.shells,[]);
  assert.deepEqual(apply(o).commands,[]);
});

test('the already started move remains identical until its body-ready tick',()=>{
  const o=input(),kit=api(),before=structuredClone(o.me);
  const queued=plain(kit.motion(o.me,3,3)),refresh=plain(kit.motion(o.me,null,3));
  assert.equal(kit.committedMove(o.me).remaining,2);
  assert.deepEqual(queued.slice(0,5),refresh.slice(0,5));
  assert.deepEqual(refresh[4],[13.5,10.5]);
  apply(o);assert.deepEqual(o.me,before);
});

test('a fresh body-ready observation can resume the same westward route',()=>{
  const c=fixture.cases[0],o=structuredClone(c.observation);
  o.tick+=2;Object.assign(o.me,{moving:false,x:13.5,y:10.5,skillCd:o.me.skillCd-2});
  assert.deepEqual(drive(o,c.state).commands,[{type:'go'}]);
});

for(const commands of [
  [{type:'fire'},{type:'go'}],
  [{type:'aim',dir:6},{type:'fire'},{type:'turn',side:'left'},{type:'go'}],
])test(`keep the original shot time and ${commands.length-1}-command prefix`,()=>{
  const o=input(),out=apply(o,commands);
  const first=commands.findIndex(c=>['turn','go','wait'].includes(c.type));
  assert.deepEqual(out.commands,commands.slice(0,first));
  assert.deepEqual(shotAt(o,out),shotAt(o,{commands}));
});

test('an original skill and shot keep their schedule before the deferred body',()=>{
  const o=input();o.me.skillCd=0;
  const commands=[{type:'skill'},{type:'fire'},{type:'go'}],out=apply(o,commands);
  assert.deepEqual(out.commands,commands.slice(0,2));
  assert.deepEqual(skillAt(o,out),skillAt(o,{commands}));
  assert.deepEqual(shotAt(o,out),shotAt(o,{commands}));
});

test('a wait suffix also leaves the body-ready observation available',()=>{
  assert.deepEqual(apply(input(),[{type:'wait'}]).commands,[]);
});

test('three gun commands cannot finish before the body-ready decision and stay queued',()=>{
  const commands=[{type:'skill'},{type:'aim',dir:6},{type:'fire'},{type:'go'}];
  assert.deepEqual(apply(input(),commands).commands,commands);
});

test('a gun after the body keeps its original command order',()=>{
  const commands=[{type:'go'},{type:'fire'}];
  assert.deepEqual(apply(input(),commands).commands,commands);
});

for(const [name,change] of [
  ['one movement tick remains',o=>o.me.x=13.8333],
  ['three movement ticks remain',o=>o.me.x=14.5],
  ['the body is already stationary',o=>{o.me.moving=false;o.me.x=13.5;}],
  ['two HP',o=>o.me.hp=2],
  ['three HP',o=>o.me.hp=3],
  ['boosted motion',o=>{o.me.effects.boost=10;o.me.x=14.5;}],
])test(`retain the original body when ${name}`,()=>{
  const o=input();change(o);assert.deepEqual(apply(o).commands,[{type:'go'}]);
});

test('speech and first-packet loadout metadata stay unchanged',()=>{
  const o=input();o.first=true;
  assert.deepEqual(apply(o,[{type:'go'}],{speech:['观察后再走'],loadout:'shield'}),
    {commands:[],speech:['观察后再走'],loadout:'shield'});
});

test('an already empty packet needs no additional body command',()=>{
  assert.deepEqual(apply(input(),[]).commands,[]);
});
