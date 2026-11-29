const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {validate} = require('../tools/check-tank-trace.cjs');
const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const script = new vm.Script(source + `
  act.testReturnCells=o=>{
    let value;
    TankKit.step(o,(me,rivals,game)=>{value=Array.from(recentRetreatCells(me,rivals,game));});
    return value;
  };
  act;`);
const plain = x => JSON.parse(JSON.stringify(x));
const dirs = [[0,-1],[1,0],[0,1],[-1,0]];
function input({tick=350,first=true,me={},rivals=[],pickups=[],board}={}) {
  const map = Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>
    x===0 || y===0 || x===20 || y===20 ? 's' : '.').join(''));
  return {tick,first,size:21,center:[10.5,10.5],map,
    me:{seat:0,x:10.5,y:10.5,cell:[10,10],hull:0,turret:0,moving:false,hp:1,lives:3,
      deaths:0,ammo:4,fireCd:0,reload:0,skill:'shield',skillCd:50,shieldHp:0,effects:{},...me},
    rivals,pickups,shells:[],bombs:[],events:[],board:board||[[0,6,3,1],[1,6,3,1],[2,0,0,0],[3,0,0,0]]};
}
const enemy = (x=10.5,y=12.5) => ({seat:1,x,y,cell:[Math.floor(x),Math.floor(y)],hull:0,
  turret:0,moving:false,hp:3,effects:{}});
function drive(act,o) {
  const out=plain(act(structuredClone(o)));validate(out,o.first);return out;
}
function destination(o,out) {
  let h=o.me.hull;
  for(const c of out.commands) {
    if(c.type==='turn') h=(h+(c.side==='right'?1:3))%4;
    if(c.type==='go') return o.me.cell.map((v,i)=>v+dirs[h][i]);
  }
  return o.me.cell;
}
function withdrawn() {
  const act=script.runInNewContext({});
  const before=input({rivals:[enemy()]});
  const first=drive(act,before);
  const next=destination(before,first);
  assert(Math.hypot(next[0]+.5-10.5,next[1]+.5-12.5)>2,
    'the existing tactical screen can choose any step that leaves this close fight');
  assert.deepEqual(next,[11,10],'this input reaches the east exit used below');
  return act;
}
function after(overrides={}) {
  return input({tick:355,first:false,me:{x:11.5,y:10.5,cell:[11,10],hull:1,skillCd:45},
    pickups:[['star',10.5,10.5]],...overrides});
}

test('the recorded 819-tick retreat continues north after the nearby rival disappears',()=>{
  const fixture=require('./fixtures/retreat-memory.json'),act=script.runInNewContext({});
  const outputs=fixture.rows.map(row=>drive(act,row.observation));
  assert.deepEqual(outputs[0],fixture.rows[0].recorded_action,'the initial moving shot is retained');
  const last=fixture.rows.at(-1).observation;
  assert.deepEqual(destination(last,outputs.at(-1)),[4,6]);
  assert(!outputs.at(-1).commands.some(c=>c.type==='fire'||c.type==='skill'));
});

test('a star route does not immediately return to the old close-combat cell after arrival at the exit',()=>{
  const act=withdrawn(),o=after(),out=drive(act,o);
  assert.deepEqual(destination(o,out),[11,10]);
  assert(!out.commands.some(c=>c.type==='fire'||c.type==='skill'));
});

test('the eight-tick rival history expires instead of permanently excluding a visible star',()=>{
  for(const [tick,expected] of [[358,[11,10]],[359,[10,10]]]) {
    const act=withdrawn(),o=after({tick}),out=drive(act,o);
    assert.deepEqual(destination(o,out),expected);
  }
});

test('the current visible position replaces the same rivals old close position',()=>{
  const act=withdrawn(),o=after({rivals:[enemy(17.5,10.5)]}),out=drive(act,o);
  assert.deepEqual(destination(o,out),[10,10]);
});

test('a rival marked dead or eliminated on the legal scoreboard no longer excludes the star route',()=>{
  for(const b of [[1,4,2,0],[1,0,0,0]]) {
    const act=withdrawn(),o=after({board:[[0,6,3,1],b,[2,0,0,0],[3,0,0,0]]}),out=drive(act,o);
    assert.deepEqual(destination(o,out),[10,10]);
  }
});

test('observing a rival without an earlier retreat does not create a general hidden-enemy keep-out area',()=>{
  const act=script.runInNewContext({});
  drive(act,input({me:{hp:3},rivals:[enemy()]}));
  const o=after(),out=drive(act,o);
  assert.deepEqual(destination(o,out),[10,10]);
});

test('health or protection recovery releases the retreat spacing while preserving star priority',()=>{
  for(const me of [{hp:2},{hp:1,skillCd:0},{hp:1,shieldHp:1,effects:{shield:15}},
    {hp:1,effects:{spawn_guard:10}}]) {
    const act=withdrawn(),o=after({me:{x:11.5,y:10.5,cell:[11,10],hull:1,skillCd:45,...me}}),out=drive(act,o);
    assert.deepEqual(destination(o,out),[10,10]);
  }
});

test('a life change or a new game clears the retreat requirement',()=>{
  for(const change of [{me:{x:11.5,y:10.5,cell:[11,10],hull:1,skillCd:45,lives:2,deaths:1}},
    {tick:1,first:true}]) {
    const act=withdrawn(),o=after(change),out=drive(act,o);
    assert.deepEqual(destination(o,out),[10,10]);
  }
});

test('the original nearby-repair priority remains available during missing-rival spacing',()=>{
  const act=withdrawn(),o=after({pickups:[['star',13.5,10.5],['repair',10.5,10.5]]}),out=drive(act,o);
  assert.deepEqual(destination(o,out),[10,10]);
});

test('a one-step star in another direction stays reachable after a retreat',()=>{
  const act=withdrawn(),o=after({pickups:[['star',11.5,9.5]]}),out=drive(act,o);
  assert.deepEqual(destination(o,out),[11,9]);
});

test('an uncompleted exit is not treated as an observed arrival',()=>{
  const act=withdrawn(),o=after({me:{x:10.8333,y:10.5,cell:[11,10],moving:true,hull:1,skillCd:45}});
  assert.deepEqual(drive(act,o).commands,[],'the still-moving body asks for its ready-tick view');
  assert.deepEqual(plain(act.testReturnCells(structuredClone(o))),[],
    'the uncompleted move has not yet made its old origin a forbidden return cell');
});

test('an unexecuted departure does not block a route from the unchanged original cell',()=>{
  const act=withdrawn(),o=after({me:{x:10.5,y:10.5,cell:[10,10],hull:1,skillCd:45},
    pickups:[['star',11.5,10.5]]});
  assert.deepEqual(destination(o,drive(act,o)),[11,10]);
});

test('a different missing rival does not turn the departure into a general keep-out area',()=>{
  const act=withdrawn(),other={...enemy(6.5,10.5),seat:2};
  const board=[[0,6,3,1],[1,0,0,0],[2,6,3,1],[3,0,0,0]];
  drive(act,after({tick:352,rivals:[other],pickups:[],board}));
  const o=after({board});
  assert.deepEqual(destination(o,drive(act,o)),[10,10]);
});

test('the old exit is forgotten after twelve ticks even with a refreshed rival observation',()=>{
  for(const [tick,expected] of [[362,[11,10]],[363,[10,10]]]) {
    const act=withdrawn();
    const refreshed=after({rivals:[enemy(6.5,10.5)],pickups:[]});
    drive(act,refreshed);
    const o=after({tick});
    assert.deepEqual(destination(o,drive(act,o)),expected);
  }
});
