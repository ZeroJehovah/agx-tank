const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {validate}=require('../tools/check-tank-trace.cjs');
const {skillAt}=require('../tools/audit-tank-shield-resources.cjs');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/recent-rival-final-guard.json')));
const plain=x=>JSON.parse(JSON.stringify(x));
const api=()=>new vm.Script(source+'\n({act,TankKit,observeRecentRivals,guardRecentRivalWait,recentRivalGuardReason})').runInNewContext({});
function seeded(last=fixture.last_observation) {
  const kit=api();
  kit.TankKit.step(structuredClone(last),(me,rivals,game)=>kit.observeRecentRivals(me,rivals,game));
  return kit;
}
function apply(mutate=()=>{},commands=[{type:'wait'}],last=fixture.last_observation) {
  const kit=seeded(last),o=structuredClone(fixture.current_observation),out={commands:structuredClone(commands),speech:[]};
  mutate(o);kit.TankKit.step(o,(me,rivals,game)=>kit.guardRecentRivalWait(me,rivals,game,out));
  validate(out,false);return plain(out);
}

test('the real511 legal history permits a current shield without changing the wait',()=>{
  const kit=seeded(),o=structuredClone(fixture.current_observation),out=plain(kit.act(o));
  validate(out,false);assert.deepEqual(out,fixture.expected);assert.equal(skillAt(o,out).tick,511);
});
test('without the earlier visible rival the original wait remains',()=>{
  assert.deepEqual(plain(api().act(structuredClone(fixture.current_observation))),fixture.parent);
});
test('preserve earlier lives and grass concealment',()=>{
  assert.deepEqual(apply(o=>{o.me.lives=2;}),fixture.parent);
  assert.deepEqual(apply(o=>{const row=o.map[8].split('');row[12]='g';o.map[8]=row.join('');}),fixture.parent);
});
test('keep an active or cooling shield and healthy body',()=>{
  for(const mutate of [o=>{o.me.shieldHp=1;},o=>{o.me.skillCd=1;},o=>{o.me.hp=2;}])
    assert.deepEqual(apply(mutate),fixture.parent);
});
test('eight-tick observations expire before the following callback',()=>{
  assert.deepEqual(apply(o=>{o.tick=513;}),fixture.parent);
});
test('a known dead rival cannot propose a new launch',()=>{
  assert.deepEqual(apply(o=>{o.board=o.board.map(b=>b[0]===1?[1,b[1],0,0]:b);}),fixture.parent);
});
test('an observed turret pointing away cannot create the remembered lane',()=>{
  const last=structuredClone(fixture.last_observation);last.rivals.find(r=>r.seat===1).turret=0;
  assert.deepEqual(apply(()=>{},undefined,last),fixture.parent);
});
test('an intervening wall or blocked forward step closes the possible muzzle',()=>{
  for(const [x,y] of [[11,6],[12,7]])
    assert.deepEqual(apply(o=>{const row=o.map[y].split('');row[x]='s';o.map[y]=row.join('');}),fixture.parent);
});
test('a currently visible rival remains handled by the parent controller',()=>{
  assert.deepEqual(apply(o=>{o.rivals.push(structuredClone(fixture.last_observation.rivals.find(r=>r.seat===1)));}),fixture.parent);
});
test('keep every existing gun, skill and selected body command',()=>{
  for(const commands of [[{type:'aim',dir:6}],[{type:'fire'}],[{type:'skill'},{type:'wait'}],[{type:'go'}],[{type:'turn',side:'left'},{type:'go'}]])
    assert.deepEqual(apply(()=>{},commands).commands,commands);
});
test('do not add this memory rule during a committed move',()=>{
  assert.deepEqual(apply(o=>{o.me.moving=true;o.me.y=8.1667;}),fixture.parent);
});
