const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const source=fs.readFileSync(process.env.TANK_POLICY_SOURCE||path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const raysFor=new vm.Script(source+`
 (o,extra=true)=>{let result;TankKit.step(o,(me,rivals,game)=>result=reactionRays(game,rivals,extra));return result;}
`).runInNewContext({});
function snapshot(rival={},blocks=[]){
 const grid=Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>x===0||x===20||y===0||y===20?'s':'.'));
 for(const[x,y]of blocks)grid[y][x]='s';
 return {tick:70,first:true,size:21,center:[10.5,10.5],map:grid.map(r=>r.join('')),
  me:{seat:0,x:8.5,y:8.5,cell:[8,8],moving:false,hull:0,turret:0,hp:1,ammo:4,fireCd:0,skillCd:30,shieldHp:0,effects:{}},
  rivals:[{seat:1,x:10.5,y:10.5,cell:[10,10],moving:false,hull:0,turret:0,hp:3,effects:{boost:10},...rival}],pickups:[],shells:[],bombs:[],board:[],events:[]};
}
function ready(o,x,y){const rays=Array.from(raysFor(o)).filter(r=>r.confidence===.55&&r.x===x&&r.y===y);assert(rays.length);return Math.min(...rays.map(r=>r.fireAt));}
test('boosted quarter turn and reverse can reach the next cell in two ticks',()=>{
 for(const[x,y]of [[11.5,10.5],[10.5,11.5],[9.5,10.5]])assert.equal(ready(snapshot(),x,y),2);
});
test('boosted straight movement retains its two-tick arrival',()=>{
 assert.equal(ready(snapshot(),10.5,9.5),2);
});
test('ordinary turns retain their body cost',()=>{
 const o=snapshot({effects:{}});assert.equal(ready(o,11.5,10.5),4);assert.equal(ready(o,10.5,11.5),5);
});
test('boost lasting through the next step still permits a free turn',()=>{
 assert.equal(ready(snapshot({effects:{boost:2}}),11.5,10.5),2);
});
test('an unfinished move must complete before the free turn and next step',()=>{
 const o=snapshot({y:10,cell:[10,10],moving:true,hull:2,effects:{boost:5}});
 assert.equal(ready(o,11.5,10.5),3);
});
test('boost that expires before the body is free does not remove turning time',()=>{
 const o=snapshot({y:10,cell:[10,10],moving:true,hull:2,effects:{boost:1}});
 assert.equal(ready(o,11.5,10.5),5);
});
test('a blocked neighbor never becomes an extra-step firing origin',()=>{
 const rays=Array.from(raysFor(snapshot({},[[11,10]])));
 assert(!rays.some(r=>r.confidence===.55&&r.x===11.5&&r.y===10.5));
});
test('shield forecasting still excludes uncommitted extra moves',()=>{
 const rays=Array.from(raysFor(snapshot(),false));assert(rays.length);assert(rays.every(r=>r.confidence===1));
});
const fixtures=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/boost-turn-timing.json')));
for(const f of fixtures)test(`legal boosted rival can reach its observed next firing origin at ${f.job.slice(0,8)}:${f.tick}`,()=>{
 const o=structuredClone(f.observation);o.rivals=o.rivals.filter(r=>r.seat===f.rival);
 assert.equal(ready(o,...f.destination),2);
});
