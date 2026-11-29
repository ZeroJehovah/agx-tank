const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {validate}=require('../tools/check-tank-trace.cjs');
const {shotAt}=require('../tools/audit-tank-fire-cooldown.cjs');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/blocked-central-shot.json')));
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const script=new vm.Script(source+'\n(o,m)=>{retreatMemory=m;return act(o);};');
const input=()=>structuredClone(fixture.observation);
function act(o) {
  const out=JSON.parse(JSON.stringify(script.runInNewContext({})(structuredClone(o),structuredClone(fixture.retreatMemory))));
  validate(out,o.first);return out;
}

test('keep the current aligned shot when a canceled far repair has no usable central route',()=>{
  const o=input(),out=act(o);
  assert.deepEqual(out.commands,[{type:'fire'}]);
  assert.deepEqual(shotAt(o,out),{tick:527,dir:7,life:1,observation_tick:527});
});

test('do not add the blocked-center shot when no distant repair was canceled',()=>{
  const o=input();o.pickups=[];
  assert.deepEqual(act(o).commands,[{type:'aim',dir:6}]);
});

test('a nearby repair still keeps its original move and same-tick aligned shot',()=>{
  const o=input();o.pickups=[['repair',14.5,9.5]];
  assert.deepEqual(act(o).commands,[{type:'fire'},{type:'turn',side:'left'},{type:'go'}]);
});

test('a cooling gun does not fire while waiting for a usable central route',()=>{
  const o=input();o.me.fireCd=1;
  assert.deepEqual(act(o).commands,[{type:'aim',dir:6}]);
});

test('an empty gun does not fire while waiting for a usable central route',()=>{
  const o=input();o.me.ammo=0;
  assert.deepEqual(act(o).commands,[{type:'aim',dir:6}]);
});

test('do not turn and fire a new optional shot from the blocked-center wait',()=>{
  const o=input();o.me.turret=6;
  assert.deepEqual(act(o).commands,[{type:'wait'}]);
});

test('the one-HP withdrawal still keeps its original body commands',()=>{
  const o=input();o.me.hp=1;
  assert.deepEqual(act(o).commands,[{type:'fire'},{type:'turn',side:'left'},{type:'go'}]);
});

test('an incoming shell keeps the original escape ahead of the blocked-center wait',()=>{
  const o=input();o.me.turret=0;o.shells=[[13.5,6.5,4,0]];
  assert.deepEqual(act(o).commands,[{type:'turn',side:'left'},{type:'go'}]);
});

test('the aligned shot preserves an existing queued body wait during committed motion',()=>{
  const o=input();
  o.map=Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>x===0||y===0||x===20||y===20?'s':'.').join(''));
  Object.assign(o.me,{x:10.5,y:15.8333,cell:[10,16],hull:2,turret:0,moving:true});
  o.rivals=[{seat:0,x:10.5,y:10.5,cell:[10,10],hull:0,turret:0,moving:false,hp:2,effects:{}},
    {seat:2,x:10.5,y:12.5,cell:[10,12],hull:0,turret:0,moving:false,hp:3,effects:{}}];
  o.pickups=[['repair',18.5,16.5]];o.shells=[];
  const out=act(o);
  assert.deepEqual(out.commands,[{type:'fire'},{type:'wait'}]);
  assert.deepEqual(shotAt(o,out),{tick:527,dir:0,life:1,observation_tick:527});
});
