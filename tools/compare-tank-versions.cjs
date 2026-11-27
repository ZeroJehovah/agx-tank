// Compare pinned sources on the same recorded inputs; no match is resimulated.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const vm = require('node:vm');
const {hash, pack, validate, readTrace} = require('./check-tank-trace.cjs');

const repo = path.resolve(__dirname, '..');
const policy = 'agents/tank/agent.js';
const git = (...args) => execFileSync('git', ['-C', repo, ...args], {maxBuffer: 8 * 1024 * 1024});
const signature = out => JSON.stringify({commands: pack(out.commands), loadout: out.loadout,
  speech: Array.from(out.speech || [])});

function pinned(name, ref) {
  const commit = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').toString().trim();
  const source = git('show', `${commit}:${policy}`);
  return {name, commit, source_sha256: hash(source),
    script: new vm.Script(source.toString('utf8') + '\nact', {filename: `${name}@${commit.slice(0, 7)}`})};
}

function compare(file, baseline, candidates) {
  const {meta, version, rows} = readTrace(file);
  assert.equal(version.source_hash, baseline.source_sha256, `${meta.job_id}: trace is not from the pinned baseline`);
  const policies = [baseline, ...candidates];
  const acts = policies.map(p => p.script.runInNewContext({}));
  const stats = policies.map(p => ({name: p.name, fire: 0, skill: 0, movement: 0,
    fire_while_cooling: 0, differing_actions: 0}));
  const changes = [];
  for (const row of rows) {
    const outputs = acts.map(act => {
      // Keep each policy's input isolated, while its JS state persists within
      // this game. Public replay fields are never passed to a policy.
      const out = act(structuredClone(row.observation));
      validate(out, row.observation.first);
      return out;
    });
    assert.equal(signature(outputs[0]), signature(row.action),
      `${meta.job_id} tick ${row.step}: frozen baseline did not reproduce its action`);
    const base = signature(outputs[0]), different = {};
    for (let i = 0; i < outputs.length; i++) {
      const out = outputs[i], count = type => out.commands.filter(c => c.type === type).length;
      stats[i].fire += count('fire');
      stats[i].skill += count('skill');
      stats[i].movement += count('go');
      stats[i].fire_while_cooling += row.observation.me.fireCd > 0 ? count('fire') : 0;
      if (signature(out) !== base) {
        stats[i].differing_actions++;
        different[policies[i].name] = out;
      }
    }
    if (Object.keys(different).length) changes.push({tick: row.observation.tick,
      hp: row.observation.me.hp, baseline: outputs[0], candidates: different});
  }
  return {job: meta.job_id, seat: version.seat, observed_source: version.source_hash,
    calls: rows.length, baseline_reproduced: true, policies: stats, changes};
}

function main(args) {
  let baselineRef;
  const requested = [], files = [], names = new Set(['baseline']);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') { files.push(...args.slice(i + 1)); break; }
    if (args[i] === '--baseline') {
      assert(!baselineRef && args[i + 1], 'Specify one baseline Git commit');
      baselineRef = args[++i];
    } else if (args[i] === '--candidate') {
      const match = /^([a-z][a-z0-9_-]*)=(.+)$/.exec(args[++i] || '');
      assert(match && !names.has(match[1]), 'Candidate must be a unique name=Git-commit');
      names.add(match[1]); requested.push(match.slice(1));
    } else throw new Error('Use -- before trace paths');
  }
  assert(baselineRef && requested.length && files.length,
    'Usage: node compare-tank-versions.cjs --baseline COMMIT --candidate NAME=COMMIT [...] -- TRACE.jsonl [...]');
  const baseline = pinned('baseline', baselineRef);
  const candidates = requested.map(([name, ref]) => pinned(name, ref));
  const traces = files.map(file => compare(file, baseline, candidates));
  const unique = new Set(traces.map(t => `${t.job}:${t.seat}`));
  assert.equal(unique.size, traces.length, 'Duplicate game/seat in comparison');
  const describe = ({script, ...p}) => p;
  console.log(JSON.stringify({baseline: describe(baseline), candidates: candidates.map(describe),
    limitation: 'Recorded inputs only; altered actions do not generate new game states.', traces}, null, 2));
}

module.exports = {pinned, compare};
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (err) { console.error(err.message); process.exitCode = 1; }
}
