const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const source=fs.readFileSync(path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/own-straight-escape.json'))).find(f=>f.tick===527);
test('overlapping uncertain tail and reflection warnings do not count as two losses',()=>{
  const inspect=new vm.Script(source+`\n(o)=>{let result;TankKit.step(o,(me,rivals,game)=>{
    const straight=shellRays(me,game,rivals).map(s=>({...s,ricochet:[]}));
    const overlapping=straight.map(s=>s.owner!==me.seat?s:{...s,
      ricochet:Array.from({length:15},(_,i)=>i===14?[13.5,5.5]:null)});
    result={
      ordinary:risk(me,0,straight.map(s=>({...s,ownSamples:0})),[],{bombs:[]}),
      straight:risk(me,0,straight,[],{bombs:[]}),
      reflected:risk(me,0,overlapping.map(s=>({...s,ownSamples:0})),[],{bombs:[]}),
      combined:risk(me,0,overlapping,[],{bombs:[]}),
    };
  });return result;}`).runInNewContext({});
  const r=inspect(structuredClone(fixture.observation));
  assert.equal(r.straight.cost-r.ordinary.cost,2.5);
  assert.equal(r.reflected.cost-r.ordinary.cost,2.5);
  assert.equal(r.combined.cost-r.ordinary.cost,2.5);
  assert.equal(r.combined.hpLoss,r.ordinary.hpLoss);
  assert.equal(r.combined.firstHit,r.ordinary.firstHit);
});
