const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const source=fs.readFileSync(process.env.TANK_POLICY_SOURCE||path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixtures=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/committed-delayed-fire.json')));
const negative=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/uncommitted-delayed-fire.json')));
const script=new vm.Script(source+'\n({act,base:o=>TankKit.step(o,onIdle)})');
const plain=x=>JSON.parse(JSON.stringify(x)),clone=x=>structuredClone(x);
const run=o=>plain(script.runInNewContext({}).act(clone(o)));
const base=o=>plain(script.runInNewContext({}).base(clone(o)));
const make=()=>clone(fixtures[0].observation);
function unchanged(o){assert.deepEqual(run(o),base(o));}
for(const f of fixtures)test(`delay aligned fire for an ongoing rival move at ${f.job.slice(0,8)}:${f.tick}`,()=>{
 assert.deepEqual(run(f.observation),f.after);
 assert.deepEqual(base(f.observation),f.before);
});
test('a delayed lane beyond known rival movement keeps the original packet',()=>{
 assert.deepEqual(run(negative.observation),negative.before);
 assert.notDeepEqual(run(negative.observation),negative.after);
});
test('a stationary rival does not qualify merely by being in the delayed lane',()=>{
 const o=make();o.rivals=o.rivals.map(r=>({...r,moving:false}));unchanged(o);
});
test('a rival completing its move this tick can choose a new step before our fire',()=>{
 const o=make();o.rivals=o.rivals.map(r=>({...r,x:r.x,y:7.1667,moving:true,hull:2,cell:[4,7]}));unchanged(o);
});
test('ordinary moving self with higher health keeps the existing action',()=>{
 for(const hp of [2,3]){const o=make();o.me.hp=hp;unchanged(o);}
});
test('a stationary self does not delay its existing body command',()=>{
 const o=make();o.me.x=o.me.cell[0]+.5;o.me.y=o.me.cell[1]+.5;o.me.moving=false;unchanged(o);
});
test('boosted self is outside the ordinary movement timing rule',()=>{
 const o=make();o.me.effects={boost:10};unchanged(o);
});
test('a cooling gun cannot use the optional delayed shot',()=>{
 for(const cd of [1,3,5]){const o=make();o.me.fireCd=cd;unchanged(o);}
});
test('an empty magazine cannot use the optional delayed shot',()=>{
 const o=make();o.me.ammo=0;o.me.reload=1;unchanged(o);
});
test('spawn protection covering the firing tick keeps the original decision',()=>{
 const o=make();o.rivals=o.rivals.map(r=>({...r,effects:{spawn_guard:10}}));unchanged(o);
});
test('missing visible rivals leaves the body packet unchanged',()=>{
 const o=make();o.rivals=[];unchanged(o);
});
test('bomb evacuation has priority over the optional shot',()=>{
 const o=make();o.bombs=[[o.me.cell[0]+.5,o.me.cell[1]+.5,4,0]];unchanged(o);
});
test('blocking the committed delayed ray leaves the original decision',()=>{
 const o=make();o.map[7]=o.map[7].slice(0,4)+'s'+o.map[7].slice(5);unchanged(o);
});
test('a ready shield packet keeps priority over optional offense',()=>{
 const o=make();o.me.skillCd=0;o.me.shieldHp=0;o.shells=[[3.5,6.5,4,0]];
 const expected=base(o);assert(expected.commands.some(c=>c.type==='skill'));assert.deepEqual(run(o),expected);
});
