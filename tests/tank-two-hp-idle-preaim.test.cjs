const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {shotAt}=require('../tools/audit-tank-fire-cooldown.cjs');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/two-hp-idle-preaim.json')));
const plain=v=>JSON.parse(JSON.stringify(v));
const api=()=>new vm.Script(source+'\n({act,TankKit,prepareTwoHpIdlePreaim,chooseRefreshPreaim,motion})').runInNewContext({});
const input=()=>structuredClone(fixture.observation);
function apply(o,commands=[]) {const kit=api(),out={commands:structuredClone(commands),speech:['same']};kit.TankKit.step(o,(me,rivals,game)=>kit.prepareTwoHpIdlePreaim(me,rivals,game,out));return plain(out);}
test('the actual empty two-HP window prepares southwest without firing or moving',()=>{
 const o=input(),out=plain(api().act(o));assert.deepEqual(out,{commands:[{type:'aim',dir:5}],speech:[]});
});
test('the conditional next own turret enables a first-half interception at the original callback',()=>{
 const kit=api();kit.act(input());const o=structuredClone(fixture.next_recorded_observation);o.me.turret=5;
 const out=plain(kit.act(o));assert.deepEqual(shotAt(o,out),{tick:362,dir:5,life:0,observation_tick:362});
 const incoming=o.shells.find(s=>s[3]===0);assert.deepEqual([o.me.x-.5,o.me.y+.5],[incoming[0]+.5,incoming[1]-.5]);
});
test('every nonempty parent packet is preserved, including wait and gun commands',()=>{
 for(const commands of [[{type:'wait'}],[{type:'go'}],[{type:'fire'}],[{type:'aim',dir:0}],
  [{type:'skill'}],[{type:'bomb'}],[{type:'turn',side:'right'},{type:'go'}]])assert.deepEqual(apply(input(),commands).commands,commands);
});
test('this additional rule does not modify one-HP, full-health or other-skill packets',()=>{
 for(const changes of [{hp:1},{hp:3},{skill:'boost'}]) {const o=input();Object.assign(o.me,changes);assert.deepEqual(apply(o).commands,[]);}
});
test('existing protection, boost or a shield ready at the callback keeps the turret',()=>{
 for(const changes of [{shieldHp:1},{effects:{spawn_guard:3}},{effects:{boost:3}},
  {skillCd:0},{skillCd:1},{skillCd:2}]){const o=input();Object.assign(o.me,changes);assert.deepEqual(apply(o).commands,[]);}
});
test('a gun that will still be unavailable cannot reserve the direction',()=>{
 for(const changes of [{fireCd:3},{ammo:0,reload:0},{ammo:0,reload:3}]){const o=input();Object.assign(o.me,changes);assert.deepEqual(apply(o).commands,[]);}
});
test('cooldown and reload completing before the callback still allow preparation',()=>{
 for(const changes of [{fireCd:2},{ammo:0,reload:2}]){const o=input();Object.assign(o.me,changes);assert.deepEqual(apply(o).commands,[{type:'aim',dir:5}]);}
});
test('the existing one-HP chooser still rejects two HP without the explicit idle flag',()=>{
 const kit=api();let result;kit.TankKit.step(input(),(me,rivals,game)=>{result=kit.chooseRefreshPreaim(me,rivals,game,{commands:[]});});assert.equal(result,null);
});
test('an already covering turret leaves the original empty packet empty',()=>{
 const o=input();o.me.turret=5;assert.deepEqual(apply(o).commands,[]);
});
test('a stationary or one-tick remaining body keeps the original empty packet',()=>{
 for(const changes of [{moving:false,x:10.5},{x:10.1667}]){const o=input();Object.assign(o.me,changes);assert.deepEqual(apply(o).commands,[]);}
});
test('no visible projectile or rival lane produces no speculative direction',()=>{
 const o=input();o.rivals=[];o.shells=[];assert.deepEqual(apply(o).commands,[]);
});
test('the added aim preserves own motion, speech and the two-tick empty-queue boundary',()=>{
 const kit=api(),o=input(),before=structuredClone(o),out={commands:[],speech:['same']};let points;
 kit.TankKit.step(o,(me,rivals,game)=>{points=plain(kit.motion(me,null,2));kit.prepareTwoHpIdlePreaim(me,rivals,game,out);});
 assert.deepEqual(o,before);assert.deepEqual(out.speech,['same']);assert.equal(out.commands.length,1);
 assert.deepEqual(points[2],[10.16665,8.5]);assert.deepEqual(points[4],[10.5,8.5]);
});
