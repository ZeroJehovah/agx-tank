const assert=require('node:assert/strict');
const {test}=require('node:test');
const {queuePlan}=require('../tools/audit-tank-moving-gun.cjs');
const me=remaining=>({x:10.5-remaining/3,y:10.5,cell:[10,10],moving:remaining>0,turret:0,effects:{}});
for(const remaining of [0,1,2])for(const turns of [0,1,2]) {
  test(`interleaved gun preserves body slots: ${remaining} movement ticks and ${turns} turns`,()=>{
    const body=[...Array.from({length:turns},()=>({type:'turn',side:'right'})),{type:'go'}];
    const changed=structuredClone(body),aim={type:'aim',dir:3},fire={type:'fire'};
    if(remaining>=2)changed.unshift(aim,fire);
    else {changed.unshift(aim);changed.splice(2,0,fire);}
    const baseline=queuePlan(me(remaining),body),candidate=queuePlan(me(remaining),changed);
    assert.deepEqual(candidate.body,baseline.body);
    assert.deepEqual(candidate.shots,[{delay:1,dir:3}]);
  });
}
test('the audit detects a full gun prefix delaying an available body',()=>{
  const body=[{type:'go'}],prefix=[{type:'aim',dir:3},{type:'fire'},...body];
  assert.equal(queuePlan(me(0),body).body[0].delay,0);
  assert.equal(queuePlan(me(0),prefix).body[0].delay,1);
});
