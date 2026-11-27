// Run an agent against recorded observations. This does not resimulate a match.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const kinds = new Set(['go', 'turn', 'wait', 'aim', 'fire', 'skill', 'bomb']);

function pack(commands) {
  return Array.from(commands, c => [c.type, c.dir, c.side]);
}

function validate(result, first) {
  assert(Object.keys(result).every(k => ['commands', 'speech', 'loadout'].includes(k)));
  assert(Array.isArray(result.commands) && result.commands.length <= 16);
  assert(result.speech === undefined || (Array.isArray(result.speech) && result.speech.length <= 1
    && result.speech.every(s => typeof s === 'string')));
  assert(result.loadout === undefined || (first && typeof result.loadout === 'string'));
  for (const c of result.commands) {
    assert(kinds.has(c.type));
    if (c.type === 'aim') assert(Number.isInteger(c.dir) && c.dir >= 0 && c.dir <= 7 && Object.keys(c).length === 2);
    else if (c.type === 'turn') assert(['left', 'right'].includes(c.side) && Object.keys(c).length === 2);
    else assert.equal(Object.keys(c).length, 1);
  }
}

function replay(file, script, sourceHash) {
  const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  const [meta, ...records] = lines.map(line => JSON.parse(line));
  const done = records.at(-1);
  assert.equal(meta.schema, 'agent-tournament.training-export.v2');
  assert.equal(meta.rules_version, 'rsi-tank-3.1');
  assert.equal(meta.observation_semantics, 'recorded_policy_input');
  assert.equal(meta.participants.length, 1);
  const version = meta.participants[0];
  const rows = records.map((row, i) => [row, lines[i + 1]]).filter(([row]) => 'observation' in row);
  const raw = rows.map(([, line]) => line + '\n').join('');
  assert(done.complete && done.type === 'export_complete');
  assert.equal(done.rows, rows.length);
  assert.equal(done.raw_bytes, Buffer.byteLength(raw));
  assert.equal(done.sha256, hash(raw));
  assert(rows.length > 0 && rows[0][0].observation.first);
  const act = script.runInNewContext({});
  const out = {
    job: meta.job_id, observed_source: version.source_hash, calls: rows.length, differing_commands: 0,
    recorded_fire_while_cooling: 0, candidate_fire_while_cooling: 0, candidate_fire: 0,
    candidate_movement: 0, node_ms: 0,
  };
  for (const [row] of rows) {
    assert.equal(row.seat, version.seat);
    const o = row.observation, start = performance.now();
    const candidate = act(o);
    out.node_ms += performance.now() - start;
    validate(candidate, o.first);
    if (JSON.stringify(pack(candidate.commands)) !== JSON.stringify(pack(row.action?.commands || []))) out.differing_commands++;
    const isFire = c => c.type === 'fire';
    const fired = candidate.commands.some(isFire);
    out.candidate_fire += Number(fired);
    out.candidate_movement += Number(candidate.commands.some(c => c.type === 'go'));
    if (o.me.fireCd > 0) {
      out.recorded_fire_while_cooling += Number(row.action?.commands?.some(isFire) || false);
      out.candidate_fire_while_cooling += Number(fired);
    }
  }
  if (version.source_hash === sourceHash) assert.equal(out.differing_commands, 0, 'Published source did not reproduce its commands');
  out.node_ms = Math.round(out.node_ms * 10) / 10;
  return out;
}

const [file, ...traces] = process.argv.slice(2);
if (!file || traces.length === 0) {
  console.error('Usage: node check-tank-trace.cjs AGENT.js TRACE.jsonl [...]');
  process.exit(2);
}
const source = fs.readFileSync(file);
const script = new vm.Script(source.toString('utf8') + '\nact', { filename: file });
const sha = hash(source);
console.log(JSON.stringify({ candidate_sha256: sha, traces: traces.map(trace => replay(trace, script, sha)) }, null, 2));
