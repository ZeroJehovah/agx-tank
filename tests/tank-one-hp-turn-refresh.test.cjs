const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {queuePlan}=require('../tools/audit-tank-moving-gun.cjs');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const refresh=new vm.Script(source+'\nrefreshOneHpTurn').runInNewContext({});
const own=(remaining=1)=>({skill:'shield',hp:1,x:10.5-remaining/3,y:10.5,cell:[10,10],moving:remaining>0,hull:1,effects:{}});
function change(me,commands) {const out={commands:structuredClone(commands),speech:['same'],loadout:'shield'};refresh(me,[],{},out);return out;}
const turn={type:'turn',side:'right'},go={type:'go'};
for(const turns of [1,2])for(const prefix of [[],[{type:'fire'}],[{type:'aim',dir:3},{type:'fire'}],
  [{type:'skill'},{type:'aim',dir:3},{type:'fire'}]]) {
 test(`observe at the original go slot with ${turns} turns and ${prefix.length} gun commands`,()=>{
  const commands=[...prefix,...Array.from({length:turns},()=>({...turn})),go],me=own();
  const before=structuredClone(me),after=change(me,commands),old=queuePlan(me,commands),next=queuePlan(me,after.commands);
  assert.deepEqual(me,before);assert.deepEqual(after.commands,commands.slice(0,-1));
  assert.deepEqual(next.body,old.body.slice(0,-1));assert.deepEqual(next.shots,old.shots);
  assert.equal(Math.max(2,next.body.at(-1).delay+1),old.body.at(-1).delay);
  assert.deepEqual(after.speech,['same']);assert.equal(after.loadout,'shield');
 });
}
test('the actual 1154-tick go slot remains two ticks after the observation',()=>{
 const me={...own(),x:9.1667,y:9.5,cell:[9,9]},out=change(me,[turn,go]);
 assert.deepEqual(out.commands,[turn]);assert.equal(queuePlan(me,[turn,go]).body.at(-1).delay,2);
});
test('other movement remainders, HP, boost and non-shield skills keep the original packet',()=>{
 for(const me of [own(0),own(2),{...own(),hp:2},{...own(),hp:3},{...own(),skill:'boost'},
   {...own(),effects:{boost:10}}])assert.deepEqual(change(me,[turn,go]).commands,[turn,go]);
});
test('an active shield or spawn guard does not change the free observation boundary',()=>{
 for(const effects of [{shield:3},{spawn_guard:3}])assert.deepEqual(change({...own(),effects,shieldHp:2},[turn,go]).commands,[turn]);
});
test('only a final go after one or two contiguous hull turns is removed',()=>{
 for(const commands of [[go],[turn],[turn,{type:'wait'}],[turn,go,go],[turn,go,{type:'fire'}],
   [{type:'wait'},turn,go],[turn,turn,turn,go],[]])assert.deepEqual(change(own(),commands).commands,commands);
});
