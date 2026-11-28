const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const source = fs.readFileSync(process.env.TANK_POLICY_SOURCE || path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const plain = x => JSON.parse(JSON.stringify(x));
const newAgent = () => new vm.Script(source + '\nact').runInNewContext({});
function snapshot(me = {}) {
  return {tick: 70, first: true, size: 21, center: [10.5, 10.5],
    map: Array.from({length:21}, (_, y) => Array.from({length:21}, (_, x) => x===0||x===20||y===0||y===20?'s':'.').join('')),
    me: {seat:0, x:10.5, y:8.8333, cell:[10,9], moving:true, hull:2, turret:4, hp:1,
      ammo:4, fireCd:0, reload:0, skill:'shield', skillCd:30, shieldHp:0, effects:{}, ...me},
    pickups:[['star',10.5,12.5]], rivals:[], shells:[], bombs:[], board:[], events:[]};
}
test('one HP defers a new body step while the current move has two ticks left', () => {
  assert.deepEqual(plain(newAgent()(snapshot())), {commands:[], speech:[], loadout:'shield'});
});
test('a fresh observation at move completion can continue the route', () => {
  const run = newAgent(); run(snapshot());
  const o = snapshot({moving:false, y:9.5}); o.tick=72; o.first=false; delete o.map;
  assert.deepEqual(plain(run(o).commands), [{type:'go'}]);
});
test('a fresh visible threat can replace the deferred route', () => {
  const run = newAgent(); run(snapshot());
  const o = snapshot({moving:false, y:9.5}); o.tick=72; o.first=false; delete o.map;
  o.shells=[[10.5,12.5,0,1]];
  assert.deepEqual(plain(run(o).commands), [{type:'turn',side:'left'}, {type:'go'}]);
});
test('one remaining tick keeps the body queue to avoid waiting for a later callback', () => {
  assert.deepEqual(plain(newAgent()(snapshot({y:9.1667})).commands), [{type:'go'}]);
});
test('two or three HP retain the original movement queue', () => {
  for (const hp of [2,3]) assert.deepEqual(plain(newAgent()(snapshot({hp})).commands), [{type:'go'}]);
});
test('stationary and boosted tanks keep their body commands', () => {
  for (const me of [{moving:false,y:9.5},{effects:{boost:10}}])
    assert.deepEqual(plain(newAgent()(snapshot(me)).commands), [{type:'go'}]);
});
// Isolate scheduling boundaries from tactical selection; integration fixtures
// below verify that the real planner preserves actual interception commands.
const schedule = new vm.Script(source + `
  (o, out) => { const step = TankKit.step; TankKit.step = () => out;
    try { return act(o); } finally { TankKit.step = step; } }
`).runInNewContext({});
test('keep the exact gun prefix, speech and loadout while deferring the body', () => {
  for (const prefix of [[], [{type:'skill'}], [{type:'fire'}], [{type:'aim',dir:6},{type:'fire'}], [{type:'skill'},{type:'fire'}]]) {
    const out={commands:[...prefix,{type:'turn',side:'left'},{type:'go'}],speech:['ready'],loadout:'shield'};
    assert.deepEqual(plain(schedule(snapshot(),structuredClone(out))), {...out,commands:prefix});
  }
});
test('a long gun prefix keeps its planned body schedule', () => {
  const out={commands:[{type:'skill'},{type:'aim',dir:6},{type:'fire'},{type:'go'}],speech:[]};
  assert.deepEqual(plain(schedule(snapshot(),structuredClone(out))),out);
});
test('do not drop a gun command after a body command', () => {
  const out={commands:[{type:'go'},{type:'fire'}],speech:[]};
  assert.deepEqual(plain(schedule(snapshot(),structuredClone(out))),out);
});
test('gun-only and empty plans remain identical', () => {
  for (const commands of [[],[{type:'aim',dir:6},{type:'fire'}]]) {
    const out={commands,speech:[]};
    assert.deepEqual(plain(schedule(snapshot(),structuredClone(out))),out);
  }
});
const fixtures=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/one-hp-refresh.json')));
for(const f of fixtures) test(`retain the gun and defer the body at ${f.job.slice(0,8)}:${f.tick}`,()=>{
  assert.deepEqual(plain(newAgent()(structuredClone(f.observation)).commands),f.expected);
});
