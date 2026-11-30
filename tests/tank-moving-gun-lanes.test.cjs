const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {Arena}=require('../tools/tank-arena.cjs');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const script=new vm.Script(source+'\n({addMovingAim,recordPossibleOwnShots,shots:()=>ownPossibleShots})');
const map=Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>x===0||y===0||x===20||y===20?'s':'.').join(''));
function scenario({remaining=0,me={},game={}}={}) {
  const context=script.runInNewContext({});
  const tank={seat:0,x:10.5-remaining/3,y:10.5,cell:[10,10],moving:remaining>0,hull:1,turret:0,hp:3,
    ammo:4,fireCd:0,skill:'shield',skillCd:60,lives:3,effects:{},shieldHp:0,...me};
  const rivals=[{seat:1,x:11.5,y:11.5,cell:[11,11],moving:false,hull:0,turret:4,hp:3,effects:{}}];
  const state={tick:400,size:21,center:[10.5,10.5],map,tile:(x,y)=>map[y]?.[x]||'s',
    passable:(x,y)=>['.','g'].includes(map[y]?.[x]),shells:[],bombs:[],pickups:[],scoreboard:[],...game};
  const out={commands:[{type:'go'}],speech:[]};
  return {context,tank,rivals,state,out};
}
function add(s) {s.context.addMovingAim(s.tank,s.rivals,s.state,s.out);return JSON.parse(JSON.stringify(s.out.commands));}

test('a stationary or one-tick moving body keeps its first command between aim and fire',()=>{
  for(const remaining of [0,1])assert.deepEqual(add(scenario({remaining})),[{type:'aim',dir:3},{type:'go'},{type:'fire'}]);
});
test('two remaining movement ticks keep both guns before the blocked body command',()=>{
  assert.deepEqual(add(scenario({remaining:2})),[{type:'aim',dir:3},{type:'fire'},{type:'go'}]);
});
test('existing guns, withdrawal, boost and a reserved defensive direction are preserved',()=>{
  for(const options of [{me:{hp:1}},{me:{fireCd:1}},{me:{ammo:0}},{me:{effects:{boost:10}}},
    {game:{retreatRequested:true}},{game:{refreshDefense:{dir:0}}},{game:{evadingDamage:true}},
    {game:{shells:[{x:8.5,y:8.5,dir:1,owner:0}]}}]) {
    const s=scenario(options);assert.deepEqual(add(s),[{type:'go'}]);
  }
  const s=scenario();s.out.commands.unshift({type:'skill'});assert.deepEqual(add(s),[{type:'skill'},{type:'go'}]);
  const full=scenario();full.out.commands=Array.from({length:16},()=>({type:'go'}));assert.equal(add(full).length,16);
});
test('an interleaved fire still records its known next-tick muzzle and direction',()=>{
  const s=scenario();add(s);s.context.recordPossibleOwnShots(s.tank,s.state,s.out);
  assert.deepEqual(JSON.parse(JSON.stringify(s.context.shots())),[{x:10.5,y:10.5,dir:3,owner:0,bounces:0,tick:401}]);
});
test('complete lane execution keeps the original movement positions while adding a hit',()=>{
  const wait='function act(){return {commands:[{type:"wait"}]};}';
  const state={tanks:[{x:10.5,y:10.5,cell:[10,10],hull:1,turret:0,skillCd:60},
    {x:11.5,y:11.5,cell:[11,11],hull:0,turret:4}],pickups:[{kind:'star',x:12.5,y:10.5}]};
  const baseline='function act(o){return {commands:[{type:"go"}]};}';
  const original=new Arena({map,sources:[baseline,wait,wait,wait],state});
  const changed=new Arena({map,sources:[source,wait,wait,wait],state});
  for(let t=1;t<=3;t++) {
    original.step();changed.step();
    assert.equal(changed.tanks[0].x,original.tanks[0].x);
    assert.equal(changed.tanks[0].y,original.tanks[0].y);
  }
  assert.equal(changed.tanks[1].hp,2);assert.equal(original.tanks[1].hp,3);
  assert.equal(changed.events.find(r=>r.event.type==='shot').frame,2);
});
