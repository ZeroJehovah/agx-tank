const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {test} = require('node:test');
const source = fs.readFileSync(process.env.TANK_POLICY_SOURCE || path.join(__dirname,'../agents/tank/agent.js'),'utf8');
const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/own-straight-escape.json')));
function run(observation) {
  const act = new vm.Script(source+'\nact').runInNewContext({});
  return JSON.parse(JSON.stringify(act(structuredClone(observation))));
}
for (const f of fixtures) test(`choose a different step before the returning own ray at ${f.job.slice(0,8)}:${f.tick}`,()=>{
  assert.deepEqual(run(f.observation),f.candidate);
});
const example = fixtures.find(f=>f.tick===527);
for (const [name, mutate] of [
  ['another owner',o=>o.shells.forEach(s=>{if(s[3]===o.me.seat)s[3]=0;})],
  ['no observed shell',o=>{o.shells=[];}],
  ['guard covering the seventh tick',o=>{o.me.effects.spawn_guard=7;}],
  ['shield covering the seventh tick',o=>{o.me.effects.shield=7;o.me.shieldHp=1;}],
  ['boosted movement',o=>{o.me.effects.boost=10;}],
  ['current move finishing one tick sooner',o=>{o.me.x=13.1667;}],
  ['half-tile miss',o=>{o.shells=o.shells.map(s=>s[3]===o.me.seat?[s[0]+.5,...s.slice(1)]:s);}],
  ['steel blocking the observed ray',o=>{const row=[...o.map[11]];row[7]='s';o.map[11]=row.join('');}],
]) test(`${name} preserves the original turn`,()=>{
  const o=structuredClone(example.observation);mutate(o);
  assert.deepEqual(run(o),example.parent);
});
for (const [name, mutate, commands] of [
  ['guard expires before contact',o=>{o.me.effects.spawn_guard=6;},[{type:'go'}]],
  ['shield has no remaining capacity',o=>{o.me.effects.shield=7;o.me.shieldHp=0;},[{type:'go'}]],
  ['shield expires before contact',o=>{o.me.effects.shield=6;o.me.shieldHp=1;},[{type:'wait'}]],
]) test(`${name} keeps a route away from the returning shell`,()=>{
  const o=structuredClone(example.observation);mutate(o);
  assert.deepEqual(run(o),{commands,speech:[]});
});
