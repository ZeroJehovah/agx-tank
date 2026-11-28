const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const source=fs.readFileSync(process.env.AGX_TANK_TEST_SOURCE||path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/combined-reserved-interaction.json')));
const observe=()=>structuredClone(fixture.observation);
const act=o=>JSON.parse(JSON.stringify(new vm.Script(source+'\nact').runInNewContext({})(o).commands));
const combined=[{type:'aim',dir:6},{type:'fire'},{type:'go'}];

test('reroute the reserved next tile while preserving the earlier committed-path interception',()=>{
  // The rival is moving east into (13.5,12.5). Continue west instead of
  // turning north there. The ongoing move still ends at (13.5,13.5), so
  // aim west at 291, fire at 292 and clash at (12.5,13.5) in its second half.
  assert.deepEqual(act(observe()),combined);
});

test('final-cooldown interception survives the destination replan',()=>{
  const o=observe();o.me.fireCd=1;
  assert.deepEqual(act(o),combined);
});

test('replanning queues a ready shield exactly once before the body action',()=>{
  const o=observe();o.me.skillCd=0;
  const code=source+`
    const passes=[];const originalIdle=onIdle;
    onIdle=(me,rivals,game,avoid=false)=>{passes.push(avoid);return originalIdle(me,rivals,game,avoid)};
    ({act,passes});`;
  const api=new vm.Script(code).runInNewContext({});
  const commands=JSON.parse(JSON.stringify(api.act(o).commands));
  assert.deepEqual(Array.from(api.passes),[false,true]);
  assert.equal(commands[0].type,'skill');
  assert.equal(commands.filter(c=>c.type==='skill').length,1);
  assert.deepEqual(commands.filter(c=>['turn','go'].includes(c.type)),[{type:'go'}]);
});

test('empty ammunition retains the alternate route without adding a shot',()=>{
  const o=observe();o.me.ammo=0;
  assert.deepEqual(act(o),[{type:'go'}]);
});
