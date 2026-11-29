const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {validate}=require('../tools/check-tank-trace.cjs');
const {shotAt}=require('../tools/audit-tank-fire-cooldown.cjs');
const fixture=require('./fixtures/return-route-aim.json');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const plain=x=>JSON.parse(JSON.stringify(x));
const seed=`(o,state)=>{
  retreatMemory=state.retreatMemory;retreatSteps=state.retreatSteps;retreatGoalMemory=state.retreatGoalMemory;
  recentRivalGuardMemory.clear();
  for(const [seat,value] of state.rivalHistory)recentRivalGuardMemory.set(seat,value);
  return act(o);
}`;
function act(o=structuredClone(fixture.observation),state=structuredClone(fixture.state)){
  const out=plain(new vm.Script(source+'\n'+seed).runInNewContext({})(o,state));
  validate(out,o.first);return out;
}
const body=fixture.parent_action.commands;

test('prepare the missed southward shot while preserving the real 506-tick east turn and go',()=>{
  const o=structuredClone(fixture.observation),out=act(o);
  assert.deepEqual(out.commands,[{type:'aim',dir:4},{type:'fire'},...body]);
  assert.deepEqual(shotAt(o,out),{tick:507,dir:4,life:2,observation_tick:506});
  assert.deepEqual(out.speech,fixture.parent_action.speech);
});

test('the one-tick body turn keeps the current completed cell as the next-tick muzzle',()=>{
  const api=new vm.Script(source+'\n({motion,muzzleAt,committedMove})').runInNewContext({});
  const me=structuredClone(fixture.observation.me),points=plain(api.motion(me,1,3));
  assert.deepEqual(points[2],[10.5,7.5]);
  assert.deepEqual(plain(api.muzzleAt(me,api.committedMove(me),1)),[10.5,7.5]);
  assert(Math.abs(points[4][0]-10.833333333333334)<1e-9);
  assert.deepEqual(act().commands.slice(2),body);
});

for(const [name,change,expected] of [
  ['a cooling gun',o=>o.me.fireCd=1,body],
  ['an empty gun',o=>o.me.ammo=0,[{type:'turn',side:'left'},{type:'go'}]],
  ['an already aligned gun',o=>o.me.turret=4,[{type:'fire'},...body]],
  ['a forward step without a turn',o=>o.me.hull=1,[{type:'go'}]],
  ['a two-tick body turn',o=>o.me.hull=3,[{type:'turn',side:'right'},{type:'turn',side:'right'},{type:'go'}]],
  ['two HP',o=>o.me.hp=2,[{type:'turn',side:'right'},{type:'turn',side:'right'},{type:'go'}]],
  ['current shield capacity',o=>{o.me.shieldHp=1;o.me.effects.shield=15;},[{type:'turn',side:'right'},{type:'turn',side:'right'},{type:'go'}]],
  ['spawn protection',o=>o.me.effects.spawn_guard=10,[{type:'turn',side:'right'},{type:'turn',side:'right'},{type:'go'}]],
  ['boosted motion',o=>o.me.effects.boost=10,body],
  ['an already committed move',o=>{o.me.moving=true;o.me.y=7.8333;},[{type:'aim',dir:4},{type:'fire'}]],
  ['a ready shield',o=>o.me.skillCd=0,[{type:'turn',side:'right'},{type:'turn',side:'right'},{type:'go'}]],
]) test(`keep the previous packet for ${name}`,()=>{
  const o=structuredClone(fixture.observation);change(o);
  assert.deepEqual(act(o).commands,expected);
});

test('an expired missing-rival observation returns to the previous gun-only response',()=>{
  const o=structuredClone(fixture.observation);o.tick=512;o.me.skillCd-=6;
  assert.deepEqual(act(o).commands,[{type:'aim',dir:4},{type:'fire'}]);
});

test('a visible rival history without a recorded retreat does not create the new combined packet',()=>{
  const state=structuredClone(fixture.state);state.retreatSteps=[];
  assert.deepEqual(act(undefined,state).commands,[{type:'aim',dir:4},{type:'fire'}]);
});

test('do not add a new shell that contacts the planned first movement step',()=>{
  const api=new vm.Script(source+'\n({TankKit,prepareReturnRouteTurn})').runInNewContext({});
  const o=structuredClone(fixture.observation);
  o.map=Array.from({length:21},(_,y)=>Array.from({length:21},(_,x)=>x===0||y===0||x===20||y===20?'s':'.').join(''));
  o.rivals=[{seat:1,x:16.5,y:7.5,cell:[16,7],moving:false,hull:0,turret:0,hp:3,effects:{}}];
  const out={commands:structuredClone(body),speech:[]};
  api.TankKit.step(o,(me,rivals,game)=>{
    game.retreatGoalIntent={returnRouteTurn:true,dir:1};
    api.prepareReturnRouteTurn(me,rivals,game,out);
  });
  assert.deepEqual(out.commands,body);
});
