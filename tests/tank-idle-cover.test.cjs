const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const source=fs.readFileSync(process.env.TANK_POLICY_SOURCE||path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const invoke=o=>JSON.parse(JSON.stringify(new vm.Script(source+'\nact').runInNewContext({})(o)));
function snapshot({me={},grass=[[11,10]],blocks=[],pickups=[],rivals=[],shells=[],bombs=[]}={}){
 const grid=Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>x===0||y===0||x===20||y===20?'s':'.'));
 for(const[x,y]of grass)grid[y][x]='g';for(const[x,y,t]of blocks)grid[y][x]=t;
 return{tick:70,first:true,size:21,center:[10.5,10.5],map:grid.map(r=>r.join('')),
  me:{seat:0,x:10.5,y:10.5,cell:[10,10],moving:false,hull:0,turret:0,hp:1,ammo:4,fireCd:0,skill:'shield',skillCd:0,shieldHp:0,effects:{},...me},
  pickups,rivals,shells,bombs,board:[],events:[]};
}
const commands=o=>invoke(o).commands;
test('idle one-HP tank moves to adjacent central grass',()=>{
 assert.deepEqual(commands(snapshot()),[{type:'turn',side:'right'},{type:'go'}]);
});
test('stay after arriving in the cover cell',()=>{
 const o=snapshot({me:{x:11.5,cell:[11,10],hull:1}});
 assert.deepEqual(commands(o),[{type:'wait'}]);
});
test('two or three HP retain the original central wait',()=>{
 for(const hp of[2,3])assert.deepEqual(commands(snapshot({me:{hp}})),[{type:'wait'}]);
});
test('an open central map without grass retains waiting',()=>{
 assert.deepEqual(commands(snapshot({grass:[]})),[{type:'wait'}]);
});
test('do not leave the central radius for grass',()=>{
 assert.deepEqual(commands(snapshot({grass:[[13,10]]})),[{type:'wait'}]);
});
test('do not take a cover route longer than three steps',()=>{
 assert.deepEqual(commands(snapshot({me:{x:8.5,cell:[8,10]},grass:[[12,10]]})),[{type:'wait'}]);
});
test('a three-step central cover route is eligible',()=>{
 assert.deepEqual(commands(snapshot({me:{x:8.5,cell:[8,10]},grass:[[11,10]]})),[{type:'turn',side:'right'},{type:'go'}]);
});
test('finish a committed move before starting idle cover travel',()=>{
 assert.deepEqual(commands(snapshot({me:{x:10.1667,cell:[10,10],moving:true,hull:1}})),[{type:'wait'}]);
});
test('visible shells keep the original threat-aware plan',()=>{
 assert.deepEqual(commands(snapshot({shells:[[2.5,2.5,0,1]]})),[{type:'wait'}]);
});
test('known bombs keep the original blast-aware plan',()=>{
 assert.deepEqual(commands(snapshot({bombs:[[15.5,15.5,20,1]]})),[{type:'wait'}]);
});
test('an attack opportunity still takes precedence',()=>{
 const o=snapshot({rivals:[{seat:1,x:10.5,y:4.5,cell:[10,4],moving:false,hull:0,turret:0,hp:3,effects:{}}]});
 assert.deepEqual(commands(o),[{type:'fire'}]);
});
test('repair, star and empty-ammo goals take precedence over cover',()=>{
 for(const kind of['repair','star','ammo']){
  const o=snapshot({me:{ammo:kind==='ammo'?0:4},pickups:[[kind,10.5,8.5]]});
  assert.deepEqual(commands(o),[{type:'go'}]);
 }
});
test('a map with unreachable central grass retains waiting',()=>{
 const o=snapshot({blocks:[[10,9,'s'],[11,10,'s'],[10,11,'s'],[9,10,'s']],grass:[[11,11]]});
 assert.deepEqual(commands(o),[{type:'wait'}]);
});
const fixtures=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/low-health-idle-cover.json'),'utf8'));
for(const[f,index]of fixtures.map((f,i)=>[f,i])){
 test(`seek nearby cover at original legal input ${f.job.slice(0,8)}:${f.tick}`,()=>{
  const expected=index===0?[{type:'turn',side:'right'},{type:'go'}]:[{type:'turn',side:'right'},{type:'turn',side:'right'},{type:'go'}];
  assert.deepEqual(commands(structuredClone(f.observation)),expected);
 });
}
