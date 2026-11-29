const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const source=fs.readFileSync(process.env.TANK_POLICY_SOURCE||path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/own-ricochet-wait.json')));
const recordedInput=()=>structuredClone(fixture.observation);
// Keep the old route while isolating the reflected-shell waiting horizon.
// Star-route preferences are checked separately on the untouched observation.
const input=()=>{
  const o=recordedInput();
  o.pickups=o.pickups.map(p=>p[0]==='star'?['ammo',p[1],p[2]]:p);
  o.me.ammo=2;
  return o;
};
const act=o=>JSON.parse(JSON.stringify(new vm.Script(source+'\nact').runInNewContext({})(o)));
const original=[{type:'turn',side:'right'},{type:'turn',side:'right'},{type:'go'}];

test('leave now when an own reflection reaches the stationary tank before its next callback',()=>{
  assert.deepEqual(act(input()).commands,[{type:'go'}]);
});

test('a second-tick reflected hit is a route warning for waiting, not certain damage',()=>{
  const inspect=new vm.Script(source+`\no=>{let result;TankKit.step(o,(me,rivals,game)=>{
    const shells=shellRays(me,game,rivals),empty={bombs:[]};
    result={wait:risk(me,null,shells,[],empty),north:risk(me,0,shells,[],empty)};
  });return result;}`).runInNewContext({});
  const r=inspect(input());
  assert(r.wait.cost>r.north.cost);
  assert.equal(r.wait.hpLoss,0);
  assert.equal(r.north.hpLoss,0);
  assert(!act(input()).commands.some(c=>['skill','fire'].includes(c.type)));
});

test('no shell and an enemy-owned shell keep the original objective',()=>{
  const empty=input();empty.shells=[];assert.deepEqual(act(empty).commands,original);
  const enemy=input();enemy.shells[0][3]=0;assert.deepEqual(act(enemy).commands,original);
});

test('protection lasting beyond the next callback keeps the original objective',()=>{
  const shield=input();shield.me.shieldHp=2;shield.me.effects.shield=3;
  assert.deepEqual(act(shield).commands,original);
  const guard=input();guard.me.effects.spawn_guard=3;
  assert.deepEqual(act(guard).commands,original);
});

test('leave before a reflected contact on the next callback first escape tick',()=>{
  const o=input();o.shells[0][0]-=1;o.shells[0][1]+=1;
  assert.deepEqual(act(o).commands,[{type:'go'}]);
});

test('a reflection beyond the next callback escape tick can be reconsidered later',()=>{
  const o=input();o.shells[0][0]-=3;o.shells[0][1]+=3;
  assert.deepEqual(act(o).commands,[{type:'wait'}]);
});

test('an obstructed escape does not invent an available route',()=>{
  const o=input(),grid=o.map.map(r=>r.split(''));
  grid[8][11]='s';o.map=grid.map(r=>r.join(''));
  assert.notDeepEqual(act(o).commands,[{type:'go'}]);
});

function recordedStarRisk(o) {
  const inspect=new vm.Script(source+`\no=>{let result;TankKit.step(o,(me,rivals,game)=>{
    const shells=shellRays(me,game,rivals),empty={bombs:[]};
    result={west:risk(me,3,shells,[],empty),north:risk(me,0,shells,[],empty),south:risk(me,2,shells,[],empty)};
  });return result;}`).runInNewContext({});
  return JSON.parse(JSON.stringify(inspect(o)));
}

test('the original star input vetoes a shorter-turn exit threatened by an own reflection',()=>{
  const o=recordedInput(),r=recordedStarRisk(o);
  assert(r.west.cost>r.north.cost);
  assert.deepEqual(act(o).commands,[{type:'go'}]);
});

test('a risky original star route keeps its established own-shell escape',()=>{
  const o=recordedInput();o.shells[0][0]-=1;o.shells[0][1]+=1;
  const r=recordedStarRisk(o);
  assert(r.south.cost>0);
  assert.equal(r.west.cost,0);
  assert.deepEqual(act(o).commands,[{type:'go'}]);
});

test('a zero-risk original star route can reduce its initial turns',()=>{
  const o=recordedInput();o.shells=[];
  const r=recordedStarRisk(o);
  assert.equal(r.south.cost,0);assert.equal(r.west.cost,0);
  assert.deepEqual(act(o).commands,[{type:'turn',side:'left'},{type:'go'}]);
});
