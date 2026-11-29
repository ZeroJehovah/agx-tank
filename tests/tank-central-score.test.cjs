const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {validate}=require('../tools/check-tank-trace.cjs');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const script=new vm.Script(source+'\nact'),dirs=[[0,-1],[1,0],[0,1],[-1,0]];
function input({me={},pickups=[],rivals=[]}={}) {
  return {tick:400,first:true,size:21,center:[10.5,10.5],
    map:Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>x===0||y===0||x===20||y===20?'s':'.').join('')),
    me:{seat:0,x:10.5,y:10.5,cell:[10,10],moving:false,hull:0,turret:0,hp:2,lives:2,
      ammo:4,fireCd:0,reload:0,skill:'shield',skillCd:50,shieldHp:0,effects:{},...me},
    pickups,rivals,shells:[],bombs:[],events:[],board:[[0,4,2,1],[1,10,2,1],[2,7,2,1],[3,0,0,0]]};
}
function act(o) {
  const out=JSON.parse(JSON.stringify(script.runInNewContext({})(structuredClone(o))));
  validate(out,o.first);return out;
}
function destination(o,out) {
  let h=o.me.hull;
  for(const c of out.commands) {
    if(c.type==='turn')h=(h+(c.side==='right'?1:3))%4;
    if(c.type==='go')return o.me.cell.map((v,i)=>v+dirs[h][i]);
  }
  return o.me.cell;
}

test('a two-HP tank already in the center waits instead of starting an eight-step repair trip',()=>{
  const o=input({pickups:[['repair',18.5,10.5]]}),out=act(o);
  assert.deepEqual(out.commands,[{type:'wait'}]);
});

test('a one-HP tank still starts the same distant repair route',()=>{
  const o=input({me:{hp:1},pickups:[['repair',18.5,10.5]]});
  assert.deepEqual(destination(o,act(o)),[11,10]);
});

test('two HP still takes a nearby repair before returning to the center',()=>{
  const o=input({pickups:[['repair',12.5,10.5]]});
  assert.deepEqual(destination(o,act(o)),[11,10]);
});

test('the original four-step repair priority stays ahead of a closer visible star',()=>{
  for(const hp of [1,2]) {
    const o=input({me:{hp},pickups:[['repair',14.5,10.5],['star',10.5,11.5]]});
    assert.deepEqual(destination(o,act(o)),[11,10]);
  }
});

test('a two-HP tank outside the center returns toward the star area rather than a far side repair',()=>{
  const o=input({me:{x:18.5,y:18.5,cell:[18,18]},pickups:[['repair',2.5,18.5]]});
  assert.deepEqual(destination(o,act(o)),[18,17]);
});

test('a visible star route remains ahead of the distant repair',()=>{
  const o=input({pickups:[['star',14.5,10.5],['repair',18.5,10.5]]});
  assert.deepEqual(destination(o,act(o)),[11,10]);
});

test('the two-HP close-combat retreat still takes priority over normal central navigation',()=>{
  const enemy={seat:1,x:10.5,y:12.5,cell:[10,12],moving:false,hull:0,turret:0,hp:3,effects:{}};
  const o=input({rivals:[enemy],pickups:[['repair',18.5,10.5]]}),next=destination(o,act(o));
  assert(Math.hypot(next[0]+.5-enemy.x,next[1]+.5-enemy.y)>2);
});

function afterWithdrawal() {
  const invoke=script.runInNewContext({});
  const enemy={seat:1,x:10.5,y:12.5,cell:[10,12],moving:false,hull:0,turret:0,hp:3,effects:{}};
  assert(invoke(input({rivals:[enemy]})).commands.some(c=>c.type==='go'));
  return invoke;
}
function aimedAfterWithdrawal(pickups) {
  const o=input({me:{hull:1,turret:0,skillCd:45},pickups,
    rivals:[{seat:1,x:10.5,y:5.5,cell:[10,5],moving:false,hull:0,turret:0,hp:2,effects:{}}]});
  o.tick=405;o.first=false;return o;
}
test('holding the center after canceling a distant repair retains the already-aligned shot',()=>{
  const invoke=afterWithdrawal(),o=aimedAfterWithdrawal([['repair',18.5,10.5]]);
  const out=JSON.parse(JSON.stringify(invoke(o)));validate(out,false);
  assert.deepEqual(out.commands,[{type:'fire'}]);
});
test('the aligned-shot exception does not create stationary combat when no distant repair was canceled',()=>{
  const invoke=afterWithdrawal(),o=aimedAfterWithdrawal([]);
  const out=JSON.parse(JSON.stringify(invoke(o)));validate(out,false);
  assert.deepEqual(out.commands,[{type:'wait'}]);
});
