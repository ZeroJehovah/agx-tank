const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const file=process.env.AGX_TANK_TEST_SOURCE || path.join(__dirname,'../agents/tank/agent.js');
const script=new vm.Script(fs.readFileSync(file,'utf8')+'\nact');
const agent=()=>script.runInNewContext({});
const types=out=>Array.from(out.commands,c=>c.type);

const reflectedShieldFixtures = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures/reflected-shell-shield.json'), 'utf8'));
for (const fixture of reflectedShieldFixtures) {
  test(`shield before a visible enemy reflection at ${fixture.job.slice(0,8)}:${fixture.tick}`, () => {
    assert.deepEqual(JSON.parse(JSON.stringify(agent()(structuredClone(fixture.observation)))), fixture.candidate);
  });
}

function reflectedShieldThreat(observation, dir) {
  const choose = new vm.Script(fs.readFileSync(file, 'utf8') + `
    (o, dir) => {
      let choice;
      TankKit.step(o, (me, rivals, game) => { choice = imminentReflectedShell(me, game, dir); });
      return choice;
    }`).runInNewContext({});
  return choose(structuredClone(observation), dir);
}

for (const [name, change] of [
  ['two HP', o => { o.me.hp=2; }],
  ['cooling shield', o => { o.me.skillCd=1; }],
  ['active shield', o => { o.me.shieldHp=1; o.me.effects.shield=5; }],
  ['spawn guard', o => { o.me.effects.spawn_guard=5; }],
]) {
  test(`do not add reflection shielding with ${name}`, () => {
    for (const fixture of reflectedShieldFixtures) {
      const o=structuredClone(fixture.observation);change(o);
      assert(!types(agent()(o)).includes('skill'));
    }
  });
}

test('reflection warning only considers enemy shells', () => {
  for (const [index, dir] of [[0,3],[1,1]]) {
    const o=structuredClone(reflectedShieldFixtures[index].observation);
    assert(reflectedShieldThreat(o,dir));
    o.shells=o.shells.map(s=>[s[0],s[1],s[2],o.me.seat]);
    assert.equal(reflectedShieldThreat(o,dir),false);
  }
});

test('reflection warning stops at brick instead of inventing a steel bounce', () => {
  for (const [index, dir] of [[0,3],[1,1]]) {
    const o=structuredClone(reflectedShieldFixtures[index].observation);
    o.map=o.map.map(row=>row.replaceAll('s','b'));
    assert.equal(reflectedShieldThreat(o,dir),false);
  }
});

test('reflection warning requires the selected path to be hit', () => {
  const o=structuredClone(reflectedShieldFixtures[1].observation);
  Object.assign(o.me, {x:8.5, cell:[8,10], moving:false});
  assert(reflectedShieldThreat(o,1));
  assert.equal(reflectedShieldThreat(o,null),false);
});

test('reflection warning rejects exact half-tile separation', () => {
  const o=structuredClone(reflectedShieldFixtures[1].observation);
  Object.assign(o.me, {x:11.5, y:7.5, cell:[11,8], hull:2, moving:true, effects:{boost:3}});
  assert.equal(reflectedShieldThreat(o,null),false);
});

test('reflection warning does not extend beyond three ticks', () => {
  const o=structuredClone(reflectedShieldFixtures[1].observation);
  o.shells[0]=[9.5,10.5,1,0];
  assert.equal(reflectedShieldThreat(o,1),false);
});

test('a cardinal shell cannot gain a steel reflection warning', () => {
  const o=structuredClone(reflectedShieldFixtures[0].observation);
  for(const dir of [0,2,4,6]) {
    o.shells[0][2]=dir;
    assert.equal(reflectedShieldThreat(o,3),false);
  }
});
