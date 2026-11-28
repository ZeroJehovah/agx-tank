const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const source=fs.readFileSync(process.env.TANK_POLICY_SOURCE||path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixtures=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/aligned-delayed-fire.json')));
const script=new vm.Script(source+'\n({act,base:o=>TankKit.step(o,onIdle),probe:o=>{let result;TankKit.step(o,(me,rivals,game)=>result={now:attackOptions(me,game,rivals),later:attackOptions(me,game,rivals,1),move:committedMove(me)});return result;}})');
const clone=o=>structuredClone(o),plain=x=>JSON.parse(JSON.stringify(x));
const run=o=>plain(script.runInNewContext({}).act(clone(o)));
const base=o=>plain(script.runInNewContext({}).base(clone(o)));
const make=()=>clone(fixtures[0].observation);
function unchanged(o){assert.deepEqual(run(o),base(o));}
for(const f of fixtures)test(`delay aligned shot until the new firing cell at ${f.job.slice(0,8)}:${f.tick}`,()=>{
 assert.deepEqual(run(f.observation),f.after);
 assert.deepEqual(f.after.commands.slice(2),f.before.commands);
 assert.equal(f.after.commands[0].dir,f.observation.me.turret);
});
test('the real held-body window has no immediate lane and a delayed aligned lane',()=>{
 const p=script.runInNewContext({}).probe(make());assert.equal(p.now.aimed,null);assert.equal(p.later.aimed.dir,1);assert.equal(p.move.remaining,2);
});
test('a synthetic observation at the completed cell allows a ready shot from that cell',()=>{
 const o=make();o.tick+=2;o.me.x=8.5;o.me.y=12.5;o.me.moving=false;
 o.rivals=[{seat:0,x:10.5,y:10.5,cell:[10,10],moving:false,hull:2,turret:4,hp:2,effects:{}}];
 const p=script.runInNewContext({}).probe(o);assert(p.now.aimed);assert.equal(p.now.aimed.dir,1);
});
test('stationary body retains the existing decision',()=>{const o=make();o.me.x=8.5;o.me.moving=false;unchanged(o);});
test('higher health retains the existing decision',()=>{for(const hp of [2,3]){const o=make();o.me.hp=hp;unchanged(o);}});
test('a gun still cooling does not queue this optional shot',()=>{for(const cd of [1,2,5]){const o=make();o.me.fireCd=cd;unchanged(o);}});
test('an empty magazine retains the existing decision even if reload is near',()=>{const o=make();o.me.ammo=0;o.me.reload=1;unchanged(o);});
test('boosted movement is outside the ordinary body timing scope',()=>{const o=make();o.me.effects={boost:10};unchanged(o);});
test('no visible target leaves the body packet alone',()=>{const o=make();o.rivals=[];unchanged(o);});
test('a tank behind spawn protection is not an optional attack target',()=>{
 const o=make();o.rivals=o.rivals.map(r=>({...r,effects:{spawn_guard:20}}));unchanged(o);
});
test('escaping a bomb cross keeps its original action',()=>{
 const o=make();o.bombs=[[8.5,12.5,10,0]];unchanged(o);
});
test('same-lane immediate firing does not add an extra delay',()=>{
 const o=make();o.rivals=[{seat:0,x:9.5,y:10.5,cell:[9,10],moving:false,hull:0,turret:0,hp:2,effects:{}}];
 const p=script.runInNewContext({}).probe(o);assert(p.now.aimed);unchanged(o);
});
test('a newly blocked delayed lane retains the existing decision',()=>{
 const o=make();o.map[11]=o.map[11].slice(0,9)+'s'+o.map[11].slice(10);unchanged(o);
});
test('a priority shield packet is preserved',()=>{
 const o=make();o.shells=[[8.5,11.5,4,2]];const expected=base(o);assert(expected.commands.some(c=>c.type==='skill'));assert.deepEqual(run(o),expected);
});
