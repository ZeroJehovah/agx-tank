const assert=require('node:assert/strict');
const {test}=require('node:test');
const {Arena}=require('../tools/tank-arena.cjs');
const wait='function act(){return {commands:[{type:"wait"}]};}';
function arena({sources=[wait,wait,wait,wait],map,state}={}) {
  return new Arena({map:map||Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>
    x===0||y===0||x===20||y===20?'s':'.').join('')),sources,state});
}

test('body and gun act together, while a queued turn waits for the current three-tick move',()=>{
  const source='function act(o){return {commands:o.first?[{type:"go"},{type:"aim",dir:0},{type:"turn",side:"right"}]:[{type:"wait"}]};}';
  const a=arena({sources:[source,wait,wait,wait]});
  a.step();assert(Math.abs(a.tanks[0].x-2.833333)<.001);assert.equal(a.tanks[0].turret,0);
  a.step();assert(Math.abs(a.tanks[0].x-3.166667)<.001);assert.equal(a.tanks[0].hull,1);
  a.step();assert.equal(a.tanks[0].x,3.5);assert.equal(a.tanks[0].hull,1);
  a.step();assert.equal(a.tanks[0].hull,2);
});
test('the last movement tick fires from the completed destination and continues reload/cooldown',()=>{
  const source='function act(o){return {commands:o.first?[{type:"go"},{type:"aim",dir:0},{type:"aim",dir:0},{type:"fire"}]:[{type:"wait"}]};}';
  const a=arena({sources:[source,wait,wait,wait]});
  a.step();a.step();a.step();
  const shot=a.events.find(r=>r.event.type==='shot').event;
  assert.equal(shot.x,3.5);assert.equal(shot.y,2.5);
  assert.equal(a.tanks[0].ammo,3);assert.equal(a.tanks[0].fireCd,4);assert.equal(a.tanks[0].reload,11);
  for(let i=0;i<12;i++)a.step();assert.equal(a.tanks[0].ammo,4);
});
test('simultaneous lethal hits award both kills before either victim respawns',()=>{
  const a=arena();Object.assign(a.tanks[0],{x:5.5,y:5.5,cell:[5,5],hp:1});
  Object.assign(a.tanks[1],{x:10.5,y:10.5,cell:[10,10],hp:1});
  a.shells=[{id:1,owner:1,x:5.5,y:4.5,dir:4,damage:1,age:4,bounces:0},
    {id:2,owner:0,x:9.5,y:10.5,dir:2,damage:1,age:4,bounces:0}];
  a.step();assert.equal(a.tanks[0].kills,1);assert.equal(a.tanks[1].kills,1);
  assert.equal(a.tanks[0].lives,2);assert.equal(a.tanks[1].lives,2);
  assert.equal(a.tanks[0].alive,false);assert.equal(a.tanks[1].alive,false);
});
test('a skill shield absorbs two damage, while respawn protection absorbs the entire hit',()=>{
  for(const spawn of [false,true]) {
    const a=arena();const t=a.tanks[0];
    Object.assign(t,{x:5.5,y:5.5,cell:[5,5],effects:spawn?{spawn_guard:1}:{shield:30},shieldHp:spawn?0:2});
    a.shells=Array.from({length:3},(_,i)=>({id:i+1,owner:1,x:5.5,y:4.5,dir:4,damage:1,age:4,bounces:0}));
    a.step();assert.equal(t.hp,spawn?3:2);
  }
});
test('the shield cooldown keeps advancing across death and the thirty-tick respawn delay',()=>{
  const a=arena();const t=a.tanks[0];Object.assign(t,{skillCd:100,hp:1});
  a.shells=[{id:1,owner:1,x:1.5,y:2.5,dir:2,damage:1,age:4,bounces:0}];
  a.step();assert.equal(t.alive,false);
  for(let i=0;i<29;i++)a.step();assert.equal(t.alive,false);
  a.step();assert.equal(t.alive,true);assert.equal(t.skillCd,69);assert.equal(t.effects.spawn_guard,19);
});
test('grass hides a distant tank until it fires; steel still blocks observation',()=>{
  const a=arena();const me=a.tanks[0],r=a.tanks[1];
  Object.assign(me,{x:8.5,y:10.5,cell:[8,10]});Object.assign(r,{x:12.5,y:10.5,cell:[12,10]});
  a.map[10][12]='g';assert.equal(a.visible(me,r,true),false);
  r.lastFire=a.tick;assert.equal(a.visible(me,r,true),true);
  a.map[10][10]='s';assert.equal(a.visible(me,r,true),false);
});
test('the recorded 146-tick ricochet moves to the collision point before its second half-step',()=>{
  const a=arena();a.map[12][8]='s';a.map[11][8]='b';
  a.shells=[{id:36,owner:3,x:9.5,y:11.5,dir:5,damage:1,age:4,bounces:0}];
  a.step();assert.equal(a.shells[0].x,9.5);assert.equal(a.shells[0].y,12.5);
  assert.equal(a.shells[0].dir,3);assert.equal(a.shells[0].bounces,1);
});
test('a freshly reflected shell can hit its shooter in the same tick',()=>{
  const a=arena();Object.assign(a.tanks[0],{x:9.5,y:9.5,cell:[9,9]});a.map[8][10]='s';
  a.shells=[{id:1,owner:0,x:9.5,y:9.5,dir:1,damage:1,age:0,bounces:0}];
  a.step();assert.equal(a.tanks[0].hp,2);assert.equal(a.shells.length,0);
});
test('every seat observes the pre-tick heading before another policy turns',()=>{
  const turn='function act(){return {commands:[{type:"turn",side:"right"}]};}';
  const observe='function act(o){return {commands:[{type:"aim",dir:o.rivals.find(r=>r.seat===0).hull*2}]};}';
  const a=arena({sources:[turn,observe,wait,wait]});
  Object.assign(a.tanks[0],{x:5.5,y:5.5,cell:[5,5]});Object.assign(a.tanks[1],{x:6.5,y:5.5,cell:[6,5]});
  a.step();assert.equal(a.tanks[0].hull,2);assert.equal(a.tanks[1].turret,2);
});
test('boost activated before a turn makes that turn free in the same tick',()=>{
  const source='function act(o){return {loadout:o.first?"boost":undefined,commands:[{type:"skill"},{type:"turn",side:"right"},{type:"go"}]};}';
  const a=arena({sources:[source,wait,wait,wait]});
  a.step();assert.equal(a.tanks[0].hull,2);assert.equal(a.tanks[0].y,3);assert.equal(a.tanks[0].effects.boost,39);
});
