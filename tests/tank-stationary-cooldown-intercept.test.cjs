const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const source=fs.readFileSync(process.env.TANK_POLICY_SOURCE||path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const script=new vm.Script(source+`
({act,probe:o=>{let result;TankKit.step(o,(me,rivals,game)=>{
 rememberBombs(game);result=interceptShot(me,game,shellRays(me,game),null,rivals);
});return result;}})`);
function snapshot(me={},shells=[[9.5,9.5,1,3]],extra={}){
 return {tick:455,first:false,size:21,center:[10.5,10.5],
 map:Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>x===0||x===20||y===0||y===20?'s':'.').join('')),
 me:{seat:0,x:11.5,y:7.5,cell:[11,7],moving:false,hull:1,turret:5,hp:1,ammo:2,fireCd:1,skillCd:27,shieldHp:0,effects:{},...me},
 rivals:[],shells,bombs:[],pickups:[],board:[],events:[],...extra};
}
const probe=o=>script.runInNewContext({}).probe(o);
const hold=o=>!!probe(o)?.holdCooldown;
test('aligned stationary gun waits one tick and clashes before next-tick contact',()=>{
 assert.deepEqual(JSON.parse(JSON.stringify(probe(snapshot()))),{dir:5,elapsed:3,holdCooldown:true});
});
test('real legal 13:15 observation queues same-direction aim then fire with body held',()=>{
 const o=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/stationary-cooldown-intercept.json')));
 const out=script.runInNewContext({}).act(o);
 assert.deepEqual(JSON.parse(JSON.stringify(out)),{commands:[{type:'aim',dir:5},{type:'fire'}],speech:[]});
});
test('an already ready gun uses existing immediate interception',()=>{assert(!hold(snapshot({fireCd:0})));});
test('two remaining cooldown ticks cannot use this packet',()=>{assert(!hold(snapshot({fireCd:2})));});
test('an empty magazine cannot fire when the cooldown finishes',()=>{assert(!hold(snapshot({ammo:0})));});
test('higher health retains the existing route decision',()=>{assert(!hold(snapshot({hp:2})));});
test('available shield keeps precedence over holding for fire',()=>{assert(!hold(snapshot({skillCd:0})));});
test('an active shield does not trigger this low-health emergency',()=>{assert(!hold(snapshot({shieldHp:1,effects:{shield:5}})));});
test('spawn protection does not trigger this low-health emergency',()=>{assert(!hold(snapshot({effects:{spawn_guard:2}})));});
test('an existing move is handled by the existing moving interception logic',()=>{
 assert(!hold(snapshot({x:11.1667,moving:true,hull:1})));
});
test('holding cannot accept a current-tick incoming hit',()=>{assert(!hold(snapshot({},[[10.5,8.5,1,3]])));});
test('a third-half contact is too early for the delayed clash',()=>{assert(!hold(snapshot({},[[10,9,1,3]])));});
test('our own shell cannot be intercepted by our own projectile',()=>{assert(!hold(snapshot({},[[9.5,9.5,1,0]])));});
test('a second imminent shell prevents holding for just one interception',()=>{
 assert(!hold(snapshot({},[[9.5,9.5,1,3],[13.5,9.5,7,2]])));
});
test('a separate own shell that hits while holding prevents this packet',()=>{
 assert(!hold(snapshot({},[[9.5,9.5,1,3],[11.5,6.5,4,0]])));
});
test('near explosion windows preserve the opportunity to leave the bomb cross',()=>{
 for(const fuse of [1,2,3,6])assert(!hold(snapshot({},undefined,{bombs:[[11.5,7.5,fuse,2]]})));
});
test('a blocked outgoing diagonal cannot intercept through terrain',()=>{
 const o=snapshot();o.map[8]=o.map[8].slice(0,10)+'s'+o.map[8].slice(11);
 assert(!hold(o));
});
test('holding is rejected if a visible rival could reach the clash point',()=>{
 const rival={seat:1,x:11.5,y:8.5,cell:[11,8],hull:0,turret:0,moving:false,hp:3,effects:{}};
 assert(!hold(snapshot({},undefined,{rivals:[rival]})));
});
test('a third foreign shell at the clash point makes the pair ambiguous',()=>{
 assert(!hold(snapshot({},[[9.5,9.5,1,3],[9.5,6.5,3,2]])));
});
test('visible shells that already clash during the aim tick need no delayed shot',()=>{
 assert(!hold(snapshot({},[[9.5,9.5,1,3],[10.5,8.5,5,2]])));
});
test('an unaligned turret does not gain this specialized delayed shot',()=>{assert(!hold(snapshot({turret:4})));});
