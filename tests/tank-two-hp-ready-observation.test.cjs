const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {validate} = require('../tools/check-tank-trace.cjs');
const {shotAt} = require('../tools/audit-tank-fire-cooldown.cjs');
const {skillAt} = require('../tools/audit-tank-shield-resources.cjs');
const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const script = new vm.Script(source + `
  ({act,peek:()=>retreatGoalMemory,
    apply:(o,out)=>TankKit.step(o,(me,rivals,game)=>refreshTwoHpReadyBody(me,rivals,game,out))});`);
const plain = x => JSON.parse(JSON.stringify(x));
const make = () => script.runInNewContext({});
function input(overrides={}) {
  const map=Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>
    x===0||y===0||x===20||y===20?'s':'.').join(''));
  const value={tick:100,first:true,size:21,center:[10.5,10.5],map,
    me:{seat:0,x:8.5,y:9.1667,cell:[8,8],hull:0,turret:0,moving:true,hp:2,lives:3,
      deaths:0,ammo:4,fireCd:0,reload:0,skill:'shield',skillCd:50,shieldHp:0,effects:{}},
    rivals:[],pickups:[['star',8.5,7.5]],shells:[],bombs:[],events:[],
    board:[[0,0,3,1],[1,0,3,1],[2,0,0,0],[3,0,0,0]]};
  return {...value,...overrides,me:{...value.me,...(overrides.me||{})}};
}
function invoke(kit,o) {const out=plain(kit.act(structuredClone(o)));validate(out,o.first);return out;}
function apply(o,commands) {
  const out={commands:structuredClone(commands),speech:[]};make().apply(structuredClone(o),out);
  validate(out,false);return out;
}

test('the actual V16 two-HP367-tick packet defers its body without inventing a departure',()=>{
  const fixture=require('./fixtures/two-hp-ready-observation.json'),kit=make();
  let out;
  for(const o of fixture.observations)out=invoke(kit,o);
  assert.deepEqual(fixture.recorded_final_action.commands,[{type:'turn',side:'right'},{type:'go'}]);
  assert.deepEqual(out.commands,[]);
  assert.notEqual(kit.peek()?.tick,367,'no new departure is recorded for the cancelled body');
});

test('an empty current view defers a two-HP step and a representative ready view resumes it',()=>{
  const kit=make(),moving=input();
  assert.deepEqual(invoke(kit,moving).commands,[]);
  const ready=input({tick:102,first:false,me:{x:8.5,y:8.5,moving:false,skillCd:48}});
  assert.deepEqual(invoke(kit,ready).commands,[{type:'go'}]);
});

test('a representative newly visible shell at the ready view can be intercepted immediately',()=>{
  const kit=make();invoke(kit,input());
  const ready=input({tick:102,first:false,me:{x:8.5,y:8.5,moving:false,skillCd:48},
    rivals:[{seat:1,x:8.5,y:6.5,cell:[8,6],hull:2,turret:4,moving:false,hp:3,effects:{}}],
    shells:[[8.5,7.5,4,1]]});
  const out=invoke(kit,ready),shot=shotAt(ready,out);
  assert(shot,'the new visible shell has a ready gun response');
  assert.equal(shot.dir,0);assert.equal(shot.tick,102);
  assert(!out.commands.some(c=>c.type==='skill'));
});

test('a short aim/fire prefix keeps the same proposed firing tick and direction',()=>{
  const o=input(),before={commands:[{type:'aim',dir:4},{type:'fire'},{type:'turn',side:'right'},{type:'go'}],speech:[]};
  const after=apply(o,before.commands);
  assert.deepEqual(after.commands,before.commands.slice(0,2));
  assert.deepEqual(shotAt(o,after),shotAt(o,before));
});

test('a short skill/fire prefix preserves both proposal schedules',()=>{
  const o=input({me:{skillCd:0}}),before={commands:[{type:'skill'},{type:'fire'},{type:'go'}],speech:[]};
  const after=apply(o,before.commands);
  assert.deepEqual(after.commands,before.commands.slice(0,2));
  assert.deepEqual(shotAt(o,after),shotAt(o,before));assert.deepEqual(skillAt(o,after),skillAt(o,before));
});

test('a body wait can use the same two-tick ready observation',()=>{
  assert.deepEqual(apply(input(),[{type:'wait'}]).commands,[]);
});

test('three gun commands remain queued rather than delaying a ready body decision',()=>{
  const commands=[{type:'aim',dir:0},{type:'aim',dir:4},{type:'fire'},{type:'turn',side:'left'},{type:'go'}];
  assert.deepEqual(apply(input(),commands).commands,commands);
});

test('gun commands after a body command keep the original mixed queue',()=>{
  const commands=[{type:'aim',dir:4},{type:'go'},{type:'fire'}];
  assert.deepEqual(apply(input(),commands).commands,commands);
});

test('one or three remaining movement ticks keep the original body schedule',()=>{
  for(const y of [8.8333,9.5])assert.deepEqual(apply(input({me:{y}}),[{type:'go'}]).commands,[{type:'go'}]);
});

test('a stationary two-HP tank keeps its body commands',()=>{
  assert.deepEqual(apply(input({me:{moving:false,x:8.5,y:8.5}}),[{type:'go'}]).commands,[{type:'go'}]);
});

test('the additional helper leaves other HP values to the existing controller',()=>{
  for(const hp of [1,3])assert.deepEqual(apply(input({me:{hp}}),[{type:'go'}]).commands,[{type:'go'}]);
});

test('boost keeps its existing faster movement schedule',()=>{
  assert.deepEqual(apply(input({me:{effects:{boost:5}}}),[{type:'go'}]).commands,[{type:'go'}]);
});

test('positive shield capacity or spawn protection does not postpone the two-HP observation',()=>{
  for(const me of [{shieldHp:1,effects:{shield:12}},{effects:{spawn_guard:10}}])
    assert.deepEqual(apply(input({me}),[{type:'go'}]).commands,[]);
});
