const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {validate}=require('../tools/check-tank-trace.cjs');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixtures=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/star-staging.json')));
const plain=x=>JSON.parse(JSON.stringify(x));
const input=(i=0)=>structuredClone(fixtures[i].observation);
function api(i=0,history=fixtures[i].legal_history){
  const kit=new vm.Script(source+'\n({act,TankKit,stageForStars,rememberStarSites,betterStarWaitingCell,sites:()=>Array.from(starStageSites.values())})').runInNewContext({});
  for(const o of history)kit.TankKit.step(structuredClone(o),(me,rivals,game)=>kit.rememberStarSites(game));
  return kit;
}
function apply(o=input(),commands=[{type:'wait'}],kit=api(),extra={}){
  const out={commands:structuredClone(commands),speech:[],...extra};
  kit.TankKit.step(o,(me,rivals,game)=>kit.stageForStars(me,rivals,game,out));
  validate(out,o.first);return plain(out);
}

test('the 08:10 quiet wait can start one west step using earlier legal star sites',()=>{
  const out=plain(api().act(input()));validate(out,false);assert.deepEqual(out,fixtures[0].expected);
});

test('the 08:15 quiet wait can start one north step under its current shield',()=>{
  const out=plain(api(1).act(input(1)));validate(out,false);assert.deepEqual(out,fixtures[1].expected);
});

test('the legal terrain routes improve the worst known-site distance',()=>{
  const kit=api();let best;
  kit.TankKit.step(input(),(me,rivals,game)=>{best=plain(kit.betterStarWaitingCell(me,game));});
  assert.equal(best.current.max,6);assert.equal(best.max,4);assert.deepEqual(best.cell,[10,9]);assert.equal(best.dir,3);
});

test('one or two known star sites cannot justify a new waiting location',()=>{
  for(const n of [0,1,2])assert.deepEqual(apply(input(),undefined,api(0,fixtures[0].legal_history.slice(0,n))),fixtures[0].parent_action);
});

test('a current star retains the original active pickup decision',()=>{
  const o=input();o.pickups.push(['star',10.5,10.5]);assert.deepEqual(apply(o),fixtures[0].parent_action);
});

test('one or two HP keeps healing and low-health priorities',()=>{
  for(const hp of [1,2]){const o=input();o.me.hp=hp;assert.deepEqual(apply(o),fixtures[0].parent_action);}
});

test('low ammunition keeps the existing supply priority',()=>{
  for(const ammo of [0,1,2]){const o=input();o.me.ammo=ammo;assert.deepEqual(apply(o),fixtures[0].parent_action);}
});

test('an already committed move keeps its original wait and callback phase',()=>{
  const o=input();o.me.moving=true;assert.deepEqual(apply(o),fixtures[0].parent_action);
});

test('boost movement keeps its existing timing',()=>{
  const o=input();o.me.effects.boost=5;assert.deepEqual(apply(o),fixtures[0].parent_action);
});

test('a visible rival retains the existing tactical response',()=>{
  const o=input();o.rivals=[{seat:2,x:11.5,y:9.5,cell:[11,9],hull:1,turret:2,hp:3,moving:false,effects:{}}];
  assert.deepEqual(apply(o),fixtures[0].parent_action);
});

test('visible own or enemy shells keep the existing avoidance',()=>{
  for(const owner of [input().me.seat,0]){const o=input();o.shells=[[11.5,9.5,2,owner]];assert.deepEqual(apply(o),fixtures[0].parent_action);}
});

test('a known bomb keeps the existing blast response',()=>{
  const o=input();o.bombs=[[12.5,9.5,5,0]];assert.deepEqual(apply(o),fixtures[0].parent_action);
});

test('gun, skill and movement packets preserve their full original order',()=>{
  for(const commands of [[{type:'fire'}],[{type:'aim',dir:1}],[{type:'skill'},{type:'wait'}],[{type:'go'}]]){
    assert.deepEqual(apply(input(),commands).commands,commands);
  }
});

test('a currently empty shield whose cooldown is not ready retains the wait',()=>{
  const o=input();o.me.shieldHp=0;o.me.effects={};assert.deepEqual(apply(o),fixtures[0].parent_action);
});

test('a ready shield permits the quiet reposition without adding a skill',()=>{
  const o=input();Object.assign(o.me,{shieldHp:0,skillCd:0,effects:{}});assert.deepEqual(apply(o),fixtures[0].expected);
});

test('active shield duration must cover turning and the first full step',()=>{
  const o=input();o.me.hull=1;o.me.effects.shield=4;assert.deepEqual(apply(o),fixtures[0].parent_action);
  o.me.effects.shield=5;assert.deepEqual(apply(o).commands,[{type:'turn',side:'right'},{type:'turn',side:'right'},{type:'go'}]);
});

test('standing at the best waiting cell retains the original wait',()=>{
  const o=input();Object.assign(o.me,{x:10.5,y:9.5,cell:[10,9]});assert.deepEqual(apply(o),fixtures[0].parent_action);
});

test('a new game clears learned sites while a respawn retains legal map knowledge',()=>{
  const kit=api();const respawn=input();respawn.me.deaths++;apply(respawn,undefined,kit);assert.equal(plain(kit.sites()).length,5);
  const fresh=input();fresh.tick=1;fresh.first=true;fresh.pickups=[];apply(fresh,undefined,kit);assert.deepEqual(plain(kit.sites()),[]);
});

test('updated terrain is used instead of a cached waiting cell',()=>{
  const kit=api(),o=input(),row=o.map[9].split('');row[10]='b';o.map[9]=row.join('');let best;
  kit.TankKit.step(o,(me,rivals,game)=>{best=plain(kit.betterStarWaitingCell(me,game));});
  if(best){assert.notDeepEqual(best.cell,[10,9]);assert.notEqual(o.map[best.cell[1]][best.cell[0]],'b');assert(best.travel<=3);}
  validate(apply(o),false);
});

test('other loadouts keep their own protection policy',()=>{
  const o=input();o.me.skill='repair';assert.deepEqual(apply(o),fixtures[0].parent_action);
});
