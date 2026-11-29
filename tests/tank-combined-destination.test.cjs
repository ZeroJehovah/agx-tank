const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const source=fs.readFileSync(process.env.AGX_TANK_TEST_SOURCE||path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/combined-reserved-interaction.json')));
const observe=()=>structuredClone(fixture.observation);
const act=o=>JSON.parse(JSON.stringify(new vm.Script(source+'\nact').runInNewContext({})(o).commands));
const combined=[{type:'aim',dir:6},{type:'fire'},{type:'go'}];
function inspect(o) {
  const code=source+`
    let planBeforeRefresh;
    const originalRefresh=refreshTwoHpBody;
    refreshTwoHpBody=(me,rivals,game,out)=>{
      planBeforeRefresh=JSON.parse(JSON.stringify(out.commands));
      return originalRefresh(me,rivals,game,out);
    };
    (o)=>({commands:act(o).commands,planned:planBeforeRefresh});`;
  return JSON.parse(JSON.stringify(new vm.Script(code).runInNewContext({})(o)));
}

test('reroute the reserved next tile while preserving the earlier committed-path interception',()=>{
  // The reserved tile still changes the planned route to west. The current
  // move and interception finish before the body can start; refresh then.
  const result=inspect(observe());
  assert.deepEqual(result.planned,combined);
  assert.deepEqual(result.commands,combined.slice(0,2));
});

test('final-cooldown interception survives the destination replan',()=>{
  const o=observe();o.me.fireCd=1;
  const result=inspect(o);
  assert.deepEqual(result.planned,combined);
  assert.deepEqual(result.commands,combined.slice(0,2));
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

test('empty ammunition retains the alternate plan and refreshes without adding a shot',()=>{
  const o=observe();o.me.ammo=0;
  const result=inspect(o);
  assert.deepEqual(result.planned,[{type:'go'}]);
  assert.deepEqual(result.commands,[]);
});
