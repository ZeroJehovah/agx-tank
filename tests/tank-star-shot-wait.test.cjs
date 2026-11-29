const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {validate}=require('../tools/check-tank-trace.cjs');
const {shotAt}=require('../tools/audit-tank-fire-cooldown.cjs');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixtures=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/star-shot-wait.json')));
const plain=x=>JSON.parse(JSON.stringify(x));
const api=()=>new vm.Script(source+'\n({act,TankKit,motion})').runInNewContext({});
const act=o=>plain(api().act(structuredClone(o)));
const input=()=>structuredClone(fixtures[0].observation);

for(const f of fixtures) test(`retain the shot and advance at ${f.job.slice(0,8)}:${f.tick}`,()=>{
 const out=act(f.observation);validate(out,f.observation.first);assert.deepEqual(out,f.after);
});

test('the queued first step projects arrival at the adjacent star at tick 56',()=>{
 const kit=api();let points;
 kit.TankKit.step(input(),me=>{points=plain(kit.motion(me,1,6));});
 assert(points[6][0]<10.5);
 assert.deepEqual(points[8],[10.5,10.5]);
});

test('a two-step target remains beyond the single newly queued go command',()=>{
 const f=fixtures[1],kit=api();let points;
 kit.TankKit.step(structuredClone(f.observation),me=>{points=plain(kit.motion(me,3,6));});
 assert.deepEqual(points[6],[8.5,10.5]);
 assert.notDeepEqual(points[6],[7.5,10.5]);
 assert.equal(act(f.observation).commands.filter(c=>c.type==='go').length,1);
});

test('the existing danger comparison can choose a different step from the star route',()=>{
 const f=fixtures[2],out=act(f.observation);
 assert.equal(f.star.dir,3);
 assert.deepEqual(out.commands,[{type:'fire'},{type:'go'}]);
 assert.equal(f.observation.me.hull,2);
});

test('preserve current-tick launch direction and timing for every new first step',()=>{
 for(const f of fixtures){
  const out=act(f.observation);
  assert.deepEqual(shotAt(f.observation,out),shotAt(f.observation,f.before));
  assert.deepEqual(out.commands.filter(c=>['fire','aim','skill'].includes(c.type)),[{type:'fire'}]);
 }
});

test('advance the visible star instead of stopping for a non-aligned ordinary shot',()=>{
 const o=input();o.me.turret=3;
  assert.deepEqual(act(o).commands,[{type:'go'}]);
});

test('keep the earlier observation opportunity with two committed movement ticks left',()=>{
 const o=input();o.me.x=8.8333;
 assert.deepEqual(act(o).commands,[{type:'fire'}]);
});

test('retain the aligned shot and advance when the visible star is farther than two route steps',()=>{
 const o=input();o.pickups=[['star',12.5,10.5]];
  assert.deepEqual(act(o).commands,[{type:'fire'},{type:'go'}]);
});

test('do not move toward a star in the visible rival committed destination',()=>{
 const o=input();Object.assign(o.rivals[0],{x:10.1667,y:10.5,cell:[10,10],moving:true,hull:1,turret:2});
 assert.deepEqual(act(o).commands,[{type:'fire'}]);
});

test('a nearby repair remains the objective at low HP while retaining the aimed shot',()=>{
 const o=input();o.me.hp=1;o.pickups.push(['repair',9.5,9.5]);
 assert.deepEqual(act(o).commands,[{type:'fire'},{type:'turn',side:'left'},{type:'go'}]);
});
