const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {validate}=require('../tools/check-tank-trace.cjs');
const {shotAt}=require('../tools/audit-tank-fire-cooldown.cjs');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/committed-fire-refresh.json')));
const input=()=>structuredClone(fixture.observation),plain=x=>JSON.parse(JSON.stringify(x));
const api=()=>new vm.Script(source+'\n({act,TankKit,refreshBeforeAlignedThirdTick,reactionRays,motion})').runInNewContext({});
function apply(o,commands=[{type:'go'}]){
 const out={commands:structuredClone(commands),speech:[]},kit=api();
 kit.TankKit.step(o,(me,rivals,game)=>kit.refreshBeforeAlignedThirdTick(me,rivals,game,out));
 validate(out,false);return plain(out);
}

test('reobserve the 03:10 committed enemy muzzle while our shield is cooling',()=>{
 const out=plain(api().act(input()));validate(out,false);assert.deepEqual(out,fixture.expected);
});

test('the old and completed muzzle have distinct current-turret launch windows',()=>{
 const kit=api();let rays;
 kit.TankKit.step(input(),(me,rivals,game)=>{rays=plain(kit.reactionRays(game,rivals,false,true));});
 assert(rays.some(r=>r.x===9.5&&r.y===11.5&&r.fireAt===1&&r.lastLaunch===1));
 assert(rays.some(r=>r.x===10.5&&r.y===11.5&&r.fireAt===2));
 assert(rays.every(r=>r.dx===1&&r.dy===-1));
});

test('keep a static enemy whose current muzzle misses the third tick',()=>{
 const o=input();Object.assign(o.rivals[0],{x:9.5,cell:[9,11],moving:false});
 assert.deepEqual(apply(o).commands,[{type:'go'}]);
});

test('do not add an enemy turret turn to the refresh condition',()=>{
 const o=input();o.rivals[0].turret=0;
 assert.deepEqual(apply(o).commands,[{type:'go'}]);
});

test('a brick truncates the completed muzzle ray before it reaches us',()=>{
 const o=input(),row=o.map[10].split('');row[11]='b';o.map[10]=row.join('');
 assert.deepEqual(apply(o).commands,[{type:'go'}]);
});

test('an expired old muzzle cannot launch at the third tick',()=>{
 const o=input();Object.assign(o.me,{x:10.5,y:11.1667,cell:[10,10],hull:0});
 const commands=[{type:'turn',side:'right'},{type:'go'}];
 assert.deepEqual(apply(o,commands).commands,commands);
});

test('three gun commands cannot advance the next callback beyond the original body',()=>{
 const commands=[{type:'aim',dir:1},{type:'aim',dir:5},{type:'fire'},{type:'go'}];
 assert.deepEqual(apply(input(),commands).commands,commands);
});

test('the two-command firing prefix keeps its original delayed launch',()=>{
 const o=input(),commands=[{type:'aim',dir:5},{type:'fire'},{type:'go'}],out=apply(o,commands);
 assert.deepEqual(out.commands,commands.slice(0,2));
 assert.deepEqual(shotAt(o,out),shotAt(o,{commands}));
});

test('one remaining movement tick has no earlier callback under the two-tick minimum',()=>{
 const o=input();o.me.x=12.1667;
 assert.deepEqual(apply(o).commands,[{type:'go'}]);
});

test('the next possible visible shell can be intercepted without a ready shield',()=>{
 const o=input();o.tick=1003;
 Object.assign(o.me,{x:12.5,y:9.5,moving:false,skillCd:58});
 Object.assign(o.rivals[0],{x:10.5,y:11.5,cell:[10,11],moving:false});
 o.shells=[[11.5,10.5,1,3]];
 const out=plain(api().act(o));validate(out,false);
 assert.equal(out.commands[0].type,'fire');
 assert.deepEqual(shotAt(o,out),{tick:1003,dir:5,life:o.me.deaths,observation_tick:1003});
 assert(!out.commands.some(c=>c.type==='skill'));
 const own=[12.5-.5,9.5+.5],incoming=[11.5+.5,10.5-.5];
 assert.deepEqual(own,incoming);
});
