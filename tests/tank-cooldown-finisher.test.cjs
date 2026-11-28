const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {shotAt}=require('../tools/audit-tank-fire-cooldown.cjs');
const {resourceStep}=require('../tools/audit-tank-fire-resources.cjs');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixtures=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/cooldown-finisher.json'),'utf8'));
const plain=x=>JSON.parse(JSON.stringify(x));
const fresh=()=>new vm.Script(source+'\nact').runInNewContext({});
const helper=new vm.Script(source+`\n(o,out)=>{
 TankKit.step(o,(me,rivals,game)=>queueCooldownFinisher(me,rivals,game,out));return out;
}`).runInNewContext({});
const runHelper=(o,commands=[{type:'wait'}])=>plain(helper(structuredClone(o),{commands:structuredClone(commands),speech:[]}));
const fixture=()=>structuredClone(fixtures[1].observation);

for(const f of fixtures){
 test(`last cooldown tick prepares a committed finisher at ${f.job.slice(0,8)}:${f.tick}`,()=>{
  const o=structuredClone(f.observation),out=plain(fresh()(o));
  assert.deepEqual(out.commands,[{type:'aim',dir:o.me.turret},{type:'fire'},...f.parent_action.commands]);
  assert.deepEqual(out.speech,f.parent_action.speech);
  const shot=shotAt(o,out);assert.equal(shot.tick,o.tick+1);assert.equal(shot.dir,o.me.turret);
  const initial={ammo:o.me.ammo,reload:o.me.reload,cooldown:o.me.fireCd,alive:true,life:o.me.deaths};
  const current=resourceStep(initial,{});assert.equal(current.state.cooldown,0);
  const next=resourceStep(current.state,{shots:[shot]});
  assert.equal(next.accepted.length,1);assert.equal(next.rejected.length,0);
 });
}

test('the delayed shot has no usable round or cooldown when reload completes too late',()=>{
 for(const change of [{fireCd:2},{ammo:0,reload:2}]){
  const o=fixture();Object.assign(o.me,change);
  assert.deepEqual(runHelper(o).commands,[{type:'wait'}]);
 }
});

test('a future target must still be completing the observed move',()=>{
 for(const change of [{moving:false,x:12.5,cell:[12,10]},{x:12.1667,cell:[12,10]}]){
  const o=fixture();Object.assign(o.rivals[0],change);
  assert.deepEqual(runHelper(o).commands,[{type:'wait'}]);
 }
});

test('one tick of flight does not reach a target two cells away or in another turret lane',()=>{
 const far=fixture();Object.assign(far.rivals[0],{y:9.5,cell:[11,9]});
 assert.deepEqual(runHelper(far).commands,[{type:'wait'}]);
 const turned=fixture();turned.me.turret=2;
 assert.deepEqual(runHelper(turned).commands,[{type:'wait'}]);
});

test('a protected or higher-HP first contact cannot be treated as a finisher',()=>{
 for(const change of [{hp:2},{effects:{shield:2}},{effects:{spawn_guard:2}}]){
  const o=fixture();Object.assign(o.rivals[0],change);
  assert.deepEqual(runHelper(o).commands,[{type:'wait'}]);
 }
});

test('boosted motion does not use the normal two-tick gun window',()=>{
 for(const whose of ['me','rival']){
  const o=fixture();(whose==='me'?o.me:o.rivals[0]).effects={boost:20};
  assert.deepEqual(runHelper(o).commands,[{type:'wait'}]);
 }
});

test('existing gun and shield orders retain their priority and exact packet',()=>{
 for(const commands of [[{type:'aim',dir:2},{type:'fire'},{type:'wait'}],
     [{type:'skill'},{type:'wait'}],[{type:'bomb'},{type:'go'}]]){
  assert.deepEqual(runHelper(fixture(),commands).commands,commands);
 }
});

test('an empty refresh packet keeps its observation window while using the gun',()=>{
 const o=fixture(),out=runHelper(o,[]);
 assert.deepEqual(out.commands,[{type:'aim',dir:o.me.turret},{type:'fire'}]);
 assert.equal(shotAt(o,out).tick,o.tick+1);
});

test('the new gun prefix never overflows the sixteen-command queue',()=>{
 const commands=Array.from({length:15},()=>({type:'go'}));
 assert.deepEqual(runHelper(fixture(),commands).commands,commands);
});

test('a terminal kill is deferred when its three points still finish behind a dead participant',()=>{
 const o=fixture();o.me.score=13;o.board=[[0,20,1,1],[1,25,0,0],[2,13,3,1],[3,8,0,0]];
 assert.deepEqual(runHelper(o).commands,[{type:'wait'}]);
});

test('a terminal score tie can finish first by retaining lives',()=>{
 const o=fixture();o.me.score=22;o.board=[[0,20,1,1],[1,25,0,0],[2,22,3,1],[3,8,0,0]];
 assert.equal(runHelper(o).commands[1].type,'fire');
});

test('the target loses its two remaining-life points when a last-life kill ends the game',()=>{
 const o=fixture();o.me.score=13;o.board=[[0,17,1,1],[1,8,0,0],[2,13,3,1],[3,8,0,0]];
 assert.equal(runHelper(o).commands[1].type,'fire');
});

test('a temporarily dead rival with lives left does not make this kill terminal',()=>{
 const o=fixture();o.me.score=13;o.board=[[0,20,1,1],[1,25,2,0],[2,13,3,1],[3,8,0,0]];
 assert.equal(runHelper(o).commands[1].type,'fire');
});
