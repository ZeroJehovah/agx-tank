const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const source=fs.readFileSync(process.env.TANK_POLICY_SOURCE||path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixtures=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/own-bounce-history.json')));
const plain=x=>JSON.parse(JSON.stringify(x));
// Inspect the defensive route before the final observation boundary, while
// still executing the complete act() and checking its actual returned packet.
const plannedSource='let testBodyPlan=null;\n'+source.replace(
 '  refreshOneHpBody(context[0], context[1], context[2], out);',
 '  testBodyPlan=JSON.parse(JSON.stringify(out));\n  refreshOneHpBody(context[0], context[1], context[2], out);');
const script=new vm.Script(plannedSource+`\n({
 run:o=>{const action=act(o);return {action,plan:testBodyPlan,counts:typeof ownBounceCounts==='undefined'?[]:Array.from(ownBounceCounts)};},
 observe:(o,out)=>{let counts;TankKit.step(o,(me,rivals,game)=>{
   observeOwnBounces(me,game);counts=Array.from(ownBounceCounts);recordPossibleOwnShots(me,game,out);
 });return counts;}
})`);
const api=()=>script.runInNewContext({});
function play(f){const a=api();let result;for(const r of f.rows)result=plain(a.run(structuredClone(r.observation)));return {a,result};}
for(const f of fixtures.slice(0,2))test(`exhausted shell retains the planned parent route at ${f.job.slice(0,8)}`,()=>{
 const {result}=play(f);assert.deepEqual(result.plan,f.rows.at(-1).recorded);
 const expected=f.job.startsWith('958ecc99')?{...f.rows.at(-1).recorded,commands:[]}:f.rows.at(-1).recorded;
 assert.deepEqual(result.action,expected);
 assert.equal(Math.max(...result.counts.map(x=>x[1])),2);
});
test('real reflection warning survives the bounce-history filter',()=>{
 const {result}=play(fixtures[2]);assert.deepEqual(result.action.commands,[{type:'aim',dir:0}]);
});
for(const [name,mutate] of [
 ['new terrain',(o)=>{o.map=structuredClone(fixtures[0].rows[0].observation.map);}],
 ['new life',(o)=>{o.me.deaths++;}],
 ['long observation gap',(o)=>{o.tick+=17;}],
 ['new match',(o)=>{o.tick=1;o.first=true;}],
])test(`${name} discards old inferred counts`,()=>{
 const {a,result}=play(fixtures[0]);assert.equal(Math.max(...result.counts.map(x=>x[1])),2);
 const o=structuredClone(fixtures[0].rows.at(-1).observation);delete o.map;o.tick++;mutate(o);
 const next=plain(a.run(o));assert(next.counts.every(x=>x[1]===0));
});
function collisionHistory(out){
 const a=api(),map=Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>x>=7||y<5?'s':'.').join(''));
 const make=(tick,shells,extra={})=>({tick,first:false,size:21,center:[10.5,10.5],
   me:{seat:0,x:5.5,y:5.5,cell:[5,5],moving:false,hull:0,turret:0,hp:3,ammo:4,fireCd:0,skillCd:0,shieldHp:0,deaths:0,effects:{}},
   rivals:[],shells,pickups:[],bombs:[],events:[],board:[],...extra});
 a.observe(make(10,[[6.5,6.5,1,0]],{map}),{commands:[]});
 const once=plain(a.observe(make(11,[[6.5,5.5,7,0]]),out));assert.deepEqual(once,[['6.5,5.5,7,0',1]]);
 return plain(a.observe(make(13,[[4.5,6.5,5,0]]),{commands:[]}));
}
test('continuous sightings infer both steel reflections without public identities',()=>{
 assert.deepEqual(collisionHistory({commands:[]}),[['4.5,6.5,5,0',2]]);
});
test('a possible fresh shot sharing the endpoint keeps the lower bounce count',()=>{
 assert.deepEqual(collisionHistory({commands:[{type:'aim',dir:5},{type:'fire'}]}),[['4.5,6.5,5,0',0]]);
});
test('a shot behind a body command resets uncertain firing history',()=>{
 assert.deepEqual(collisionHistory({commands:[{type:'go'},{type:'fire'}]}),[['4.5,6.5,5,0',0]]);
});
