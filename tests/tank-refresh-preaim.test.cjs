const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {test} = require('node:test');
const {validate} = require('../tools/check-tank-trace.cjs');
const {shotAt} = require('../tools/audit-tank-fire-cooldown.cjs');
const source = fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/refresh-preaim.json')));
const input = () => structuredClone(fixture.window_729.observation);
const plain = x => JSON.parse(JSON.stringify(x));
const api = () => new vm.Script(source+'\n({act,TankKit,prepareRefreshInterception,motion})').runInNewContext({});
function apply(o,commands=[]) {
  const kit=api(),out={commands:structuredClone(commands),speech:['watch']};
  kit.TankKit.step(o,(me,rivals,game)=>kit.prepareRefreshInterception(me,rivals,game,out));
  validate(out,false);return plain(out);
}

test('prepare south in the actual V11 two-tick observation window',()=>{
  const out=plain(api().act(input()));validate(out,false);
  assert.deepEqual(out,fixture.window_729.expected);
  assert(!out.commands.some(c=>c.type==='fire'||c.type==='skill'));
});

test('the conditional next turret can use the existing first-half interception',()=>{
  const kit=api(),o=input();kit.act(o);
  const next=structuredClone(fixture.window_729.next_observation);next.me.turret=4;
  const out=plain(kit.act(next));validate(out,false);
  assert.deepEqual(shotAt(next,out),{tick:731,dir:4,life:2,observation_tick:731});
  const outgoing=[next.me.x,next.me.y+.5],s=next.shells[0],incoming=[s[0],s[1]-.5];
  assert.deepEqual(outgoing,incoming);
});

test('prepare a visible third-tick shell before the old body suffix',()=>{
  const f=fixture.known_body_window;
  assert.deepEqual(plain(api().act(structuredClone(f.observation))),f.expected);
});

test('a visible shell has priority over a hypothetical shorter flight',()=>{
  const o=input();o.shells.push([10.5,11.5,6,0]);
  assert.deepEqual(apply(o).commands,[{type:'aim',dir:2}]);
});

test('reordering or duplicating opponents does not change the chosen direction',()=>{
  const o=input();o.rivals.reverse();o.rivals.push(structuredClone(o.rivals.at(-2)));
  assert.deepEqual(apply(o).commands,[{type:'aim',dir:4}]);
});

test('an already covering turret needs only a fresh observation',()=>{
  const o=input();o.me.turret=4;
  assert.deepEqual(apply(o,[{type:'go'}]).commands,[]);
  assert.deepEqual(apply(o).commands,[]);
});

test('a shield ready at the new callback preserves the old turret',()=>{
  for(const skillCd of [0,1,2]) {
    const o=input();o.me.skillCd=skillCd;o.me.ammo=0;o.me.reload=0;
    assert.deepEqual(apply(o,[{type:'go'}]).commands,[]);
  }
});

test('the gun must finish cooling before the two-tick callback',()=>{
  const ready=input();ready.me.fireCd=2;
  assert.deepEqual(apply(ready).commands,[{type:'aim',dir:4}]);
  const late=input();late.me.fireCd=3;
  assert.deepEqual(apply(late,[{type:'go'}]).commands,[{type:'go'}]);
});

test('an empty gun needs a reload completion before the new callback',()=>{
  const ready=input();ready.me.ammo=0;ready.me.reload=2;
  assert.deepEqual(apply(ready).commands,[{type:'aim',dir:4}]);
  for(const reload of [0,3]) {
    const late=input();late.me.ammo=0;late.me.reload=reload;
    assert.deepEqual(apply(late,[{type:'go'}]).commands,[{type:'go'}]);
  }
});

test('preparation retains every existing gun and skill prefix',()=>{
  for(const prefix of [
    [{type:'aim',dir:4}], [{type:'fire'}], [{type:'skill'}], [{type:'bomb'}],
    [{type:'aim',dir:4},{type:'fire'}],
  ]) {
    const commands=[...prefix,{type:'go'}];
    assert.deepEqual(apply(input(),commands),{commands,speech:['watch']});
  }
});

test('a shell contacting before the next callback needs another defense',()=>{
  const o=input();o.rivals=[];o.shells=[[9.5,11.5,6,0]];
  assert.deepEqual(apply(o,[{type:'go'}]).commands,[{type:'go'}]);
});

test('a first-half arrival without an earlier opposing clash is excluded',()=>{
  const o=input();o.rivals=[];o.shells=[[10,11.5,6,0]];
  assert.deepEqual(apply(o,[{type:'go'}]).commands,[{type:'go'}]);
});

test('an intervening brick stops the predicted current-turret shot',()=>{
  const o=input();o.rivals=[o.rivals[1]];o.shells=[];
  const row=o.map[12].split('');row[7]='b';o.map[12]=row.join('');
  assert.deepEqual(apply(o,[{type:'go'}]).commands,[{type:'go'}]);
});

test('the preparation condition does not add an enemy turret turn',()=>{
  const o=input();o.rivals=[o.rivals[1]];o.rivals[0].turret=2;o.shells=[];
  assert.deepEqual(apply(o,[{type:'go'}]).commands,[{type:'go'}]);
});

test('the preparation condition does not invent an additional enemy step',()=>{
  const o=input();o.shells=[];
  o.rivals=[{seat:1,x:7.5,y:15.5,cell:[7,15],moving:false,hull:0,turret:0,hp:1,effects:{}}];
  assert.deepEqual(apply(o,[{type:'go'}]).commands,[{type:'go'}]);
});

test('protected or differently timed movement keeps its original body command',()=>{
  const mutations=[o=>{o.me.hp=2;},o=>{o.me.shieldHp=1;},o=>{o.me.effects.spawn_guard=3;},
    o=>{o.me.effects.boost=10;},o=>{o.me.x=7.1667;},o=>{o.me.moving=false;o.me.x=7.5;},
    o=>{o.me.skill='repair';}];
  for(const mutate of mutations) {
    const o=input();mutate(o);
    assert.deepEqual(apply(o,[{type:'go'}]).commands,[{type:'go'}]);
  }
});

test('keep the short committed finisher at the real767 observation',()=>{
  const f=fixture.committed_finisher_window,kit=api();
  assert.deepEqual(plain(kit.act(structuredClone(f.observation))),f.expected);
  const out=plain(kit.act(structuredClone(f.next_observation)));
  assert.deepEqual(out,f.next_expected);
  assert.equal(shotAt(f.next_observation,out).dir,5);
});

test('a visible arrival takes priority over the committed finishing direction',()=>{
  const o=structuredClone(fixture.committed_finisher_window.observation);
  o.shells.push([12.5,10.5,6,1]);
  assert.deepEqual(apply(o).commands,[{type:'aim',dir:2}]);
});

test('a two-HP target does not reserve the one-tick finishing direction',()=>{
  const o=structuredClone(fixture.committed_finisher_window.observation);o.rivals[1].hp=2;
  assert.deepEqual(apply(o).commands,[{type:'aim',dir:7}]);
});

test('a shield still covering the callback does not reserve a finisher',()=>{
  const o=structuredClone(fixture.committed_finisher_window.observation);o.rivals[1].effects.shield=3;
  assert.deepEqual(apply(o).commands,[{type:'aim',dir:7}]);
});

test('a blocked completed muzzle cannot reserve a finishing direction',()=>{
  const o=structuredClone(fixture.committed_finisher_window.observation);
  Object.assign(o.rivals[1],{x:8.5,y:12.1667,cell:[8,12],hull:0});
  for(const [x,y] of [[8,10],[9,11]]) {
    const row=o.map[y].split('');row[x]='b';o.map[y]=row.join('');
  }
  assert.deepEqual(apply(o).commands,[{type:'aim',dir:7}]);
});
