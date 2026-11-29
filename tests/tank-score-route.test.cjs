const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {validate} = require('../tools/check-tank-trace.cjs');

const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const api = () => new vm.Script(source + '\n({act,TankKit,retreatPlan,strategicPlan,attackOptions,blastZones})').runInNewContext({});
function input({me = {}, rivals = [], pickups = [], shells = [], bombs = [], blocks = []} = {}) {
  const map = Array.from({length:21}, (_, y) => Array.from({length:21}, (_, x) =>
    x === 0 || x === 20 || y === 0 || y === 20 ? 's' : '.'));
  for (const [x,y,tile] of blocks) map[y][x] = tile;
  return {tick:350, first:true, size:21, center:[10.5,10.5], map:map.map(row=>row.join('')),
    me:{seat:0,x:10.5,y:10.5,cell:[10,10],hull:0,turret:0,moving:false,hp:3,lives:2,
      ammo:4,fireCd:0,reload:0,skill:'shield',skillCd:50,shieldHp:0,effects:{},...me},
    rivals,pickups,shells,bombs,events:[],board:[[0,4,2,1],[1,15,2,1],[2,10,1,1],[3,3,0,0]]};
}
const rival = (x,y,hp=3,extra={}) => ({seat:1,x,y,cell:[Math.floor(x),Math.floor(y)],
  moving:false,hull:0,turret:0,hp,effects:{},...extra});
function plan(observation) {
  const kit=api(); let selected;
  kit.TankKit.step(structuredClone(observation), (me,rivals,game) => {
    const occupied=new Set(rivals.map(r=>r.cell.join(',')));
    const blast=kit.blastZones(game);
    selected=kit.strategicPlan(me,game,null,kit.attackOptions(me,game,rivals).best,occupied,blast.union,rivals);
  });
  return plain(selected);
}
function act(observation) {
  const out=plain(api().act(structuredClone(observation)));
  validate(out,observation.first);
  return out;
}
function firstDestination(observation,out) {
  let heading=observation.me.hull;
  for(const command of out.commands) {
    if(command.type==='turn') heading=(heading+(command.side==='left'?3:1))%4;
    if(command.type==='go') {
      const directions=[[0,-1],[1,0],[0,1],[-1,0]];
      return observation.me.cell.map((v,i)=>v+directions[heading][i]);
    }
  }
  return observation.me.cell;
}

test('a four-step visible star takes priority over a normal clear shot',()=>{
  const o=input({me:{turret:6},rivals:[rival(5.5,10.5)],pickups:[['star',14.5,10.5]]});
  assert.equal(plan(o).objective,'star');
  const out=act(o);
  assert.deepEqual(firstDestination(o,out),[11,10]);
  assert.equal(out.commands[0].type,'fire');
});

test('a star route does not stop to turn the turret for an ordinary shot',()=>{
  const o=input({rivals:[rival(5.5,10.5)],pickups:[['star',14.5,10.5]]});
  const out=act(o);
  assert.deepEqual(firstDestination(o,out),[11,10]);
  assert(!out.commands.some(c=>c.type==='aim'||c.type==='fire'));
});

test('an unshielded one-HP target within two shot ticks remains a finisher',()=>{
  const o=input({rivals:[rival(10.5,8.5,1)],pickups:[['star',14.5,10.5]]});
  assert.equal(plan(o).objective,'finisher');
  assert.deepEqual(act(o).commands,[{type:'fire'}]);
});

test('a shielded or distant one-HP rival does not take priority over the star',()=>{
  for(const r of [rival(10.5,8.5,1,{effects:{shield:20}}),rival(10.5,5.5,1)]) {
    const o=input({rivals:[r],pickups:[['star',14.5,10.5]]});
    assert.equal(plan(o).objective,'star');
  }
});

test('nearby repair remains ahead of both a star and a finisher at low HP',()=>{
  const o=input({me:{hp:1},rivals:[rival(10.5,8.5,1)],
    pickups:[['star',14.5,10.5],['repair',9.5,10.5]]});
  assert.equal(plan(o).objective,'repair');
  assert.deepEqual(firstDestination(o,act(o)),[9,10]);
});

test('one HP without protection chooses a step away from a nearby stronger rival',()=>{
  const enemy=rival(10.5,12.5);
  const o=input({me:{hp:1},rivals:[enemy],pickups:[['star',10.5,13.5]]});
  assert.equal(plan(o).objective,'retreat');
  const next=firstDestination(o,act(o));
  assert(Math.hypot(next[0]+.5-enemy.x,next[1]+.5-enemy.y)>2);
});

test('two HP also withdraws from a close rival during shield cooldown',()=>{
  const o=input({me:{hp:2},rivals:[rival(10.5,12.5)],pickups:[['star',10.5,13.5]]});
  assert.equal(plan(o).objective,'retreat');
});

test('a low-HP pickup decision does not walk back into the fight after withdrawing',()=>{
  const kit=api();
  const before=input({me:{hp:1,turret:4},rivals:[rival(10.5,12.5)]});
  const first=plain(kit.act(before));
  const departure=firstDestination(before,first);
  assert(Math.hypot(departure[0]+.5-10.5,departure[1]+.5-12.5)>2);
  const o=input({me:{hp:1,turret:4,skillCd:35,cell:[10,7],x:10.5,y:7.5},
    rivals:[rival(10.5,12.5)],pickups:[['star',10.5,10.5]]});
  o.tick=365; o.first=false;
  const out=plain(kit.act(o)),next=firstDestination(o,out);
  if (out.commands.some(c=>c.type==='fire')) assert(out.commands.some(c=>c.type==='go'));
  assert(Math.hypot(next[0]+.5-10.5,next[1]+.5-12.5)>=5);
});

test('a ready shield or remaining protection avoids a mandatory retreat',()=>{
  for(const me of [{hp:1,skillCd:0},{hp:1,shieldHp:1,effects:{shield:10}},
    {hp:1,effects:{spawn_guard:15}}]) {
    const o=input({me,rivals:[rival(10.5,12.5)],pickups:[['star',14.5,10.5]]});
    assert.equal(plan(o).objective,'star');
  }
});

test('retreat routing uses an available side exit when forward is blocked',()=>{
  const o=input({me:{hp:1},rivals:[rival(10.5,12.5)],blocks:[[10,9,'s']]});
  const out=act(o),next=firstDestination(o,out);
  assert.equal(plan(o).objective,'retreat');
  assert(['.','g'].includes(o.map[next[1]][next[0]]));
  assert.notDeepEqual(next,[10,9]);
});

test('a moving tank preserves observation before queuing another star step',()=>{
  const o=input({me:{moving:true,x:9.8333,cell:[10,10],hull:1},
    rivals:[rival(9.5,5.5)],pickups:[['star',14.5,10.5]]});
  assert.equal(plan(o).objective,'star_refresh');
  assert(!act(o).commands.some(c=>c.type==='go'));
});

test('zero ammunition or cooling gun still allows a legal star route',()=>{
  for(const me of [{ammo:0},{fireCd:3}]) {
    const o=input({me,rivals:[rival(5.5,10.5)],pickups:[['star',14.5,10.5]]});
    const out=act(o);
    assert.equal(plan(o).objective,'star');
    assert(!out.commands.some(c=>c.type==='fire'));
    assert.deepEqual(firstDestination(o,out),[11,10]);
  }
});

test('an unreachable star does not replace an available shot',()=>{
  const o=input({rivals:[rival(10.5,5.5)],pickups:[['star',14.5,10.5]],
    blocks:[[13,10,'s'],[15,10,'s'],[14,9,'s'],[14,11,'s']]});
  assert.equal(plan(o).objective,'fight');
  assert.deepEqual(act(o).commands,[{type:'fire'}]);
});

test('an imminent incoming shell can override the strategic star direction',()=>{
  const o=input({me:{hp:1,turret:2,skillCd:0},rivals:[],
    pickups:[['star',14.5,10.5]],shells:[[11.5,10.5,6,1]]});
  const out=act(o);
  assert(out.commands.some(c=>c.type==='skill'||c.type==='fire'));
});
