// Run an agent against recorded observations. This does not resimulate a match.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const kinds = new Set(['go', 'turn', 'wait', 'aim', 'fire', 'skill', 'bomb']);
const headings = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];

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

function gunPlan(o, commands) {
  let dir = o.me.turret, delay = 0;
  for (const c of commands) {
    if (c.type === 'fire') return {dir, delay};
    if (c.type === 'aim') dir = c.dir;
    if (c.type === 'aim' || c.type === 'skill' || c.type === 'bomb') delay++;
    else return null; // Do not guess a fire tick behind a body command.
  }
  return null;
}

function launchCell(me, delay) {
  const x = me.cell[0] + 0.5, y = me.cell[1] + 0.5;
  const [dx, dy] = headings[me.hull * 2];
  const ticks = me.effects?.boost ? 2 : 3;
  if (me.moving && Math.round(ticks * Math.hypot(me.x - x, me.y - y)) > delay + 1) return [x - dx, y - dy];
  return [x, y];
}

// A deliberately fixed trajectory check: no return fire, ricochets, new
// movements or map changes are simulated after the recorded observation.
function contact(frames, tiles, tick, seat, x, y, dir) {
  const [dx, dy] = headings[dir];
  const solid = (i, j) => !tiles[j]?.[i] || 'sbm'.includes(tiles[j][i]);
  let px = Math.floor(x + dx * 1e-7), py = Math.floor(y + dy * 1e-7);
  for (let i = 1, end = dx && dy ? 10 : 14; i <= end; i++) {
    const sx = x + dx * i / 2, sy = y + dy * i / 2;
    const nx = Math.floor(sx + dx * 1e-7), ny = Math.floor(sy + dy * 1e-7);
    if (solid(nx, ny) || (nx !== px && ny !== py && solid(nx, py) && solid(px, ny))) break;
    px = nx; py = ny;
    const at = tick + Math.floor((i - 1) / 2), state = frames.get(at);
    if (!state) break;
    if (state.some(r => r.seat !== seat &&
        (r.alive || frames.get(at - 1)?.some(p => p.seat === r.seat && p.alive)) &&
        (r.x - sx) ** 2 + (r.y - sy) ** 2 <= 0.26)) return true;
  }
  return false;
}

function geometryProbe(traceFile, meta, seat) {
  assert(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(meta.job_id));
  const file = path.resolve(path.dirname(traceFile), '../replays', meta.job_id + '.json');
  const replay = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert(replay.complete);
  assert.equal(replay.descriptor.job_id, meta.job_id);
  assert.equal(replay.descriptor.rules_version, meta.rules_version);
  const frames = new Map(replay.streams.public_frames.map(f => [f.source_tick, f.state.tanks]));
  const recorded = new Map(), hits = new Set();
  for (const {frame, event: e} of replay.streams.public_events) {
    if (e.type === 'shot' && e.seat === seat) recorded.set(frame, e);
    if (e.type === 'hit' && e.source === 'shell' && e.shooter === seat) hits.add(e.id);
  }
  const stats = {
    recorded_shots: recorded.size, linked_recorded_shots: 0, candidate_shots: 0,
    actual_recorded_hits: hits.size, supported_recorded_hits: 0,
    recorded_contacts: 0, candidate_contacts: 0,
  };
  let tiles;
  function observe(o, baseline, candidate) {
    tiles = o.map || tiles;
    const a = gunPlan(o, baseline);
    if (a) {
      const tick = o.tick + a.delay, shot = recorded.get(tick);
      if (shot && shot.dir === a.dir) {
        stats.linked_recorded_shots++;
        if (contact(frames, tiles, tick, seat, shot.x, shot.y, shot.dir)) {
          stats.recorded_contacts++;
          if (hits.has(shot.shell_id)) stats.supported_recorded_hits++;
        }
      }
    }
    const b = gunPlan(o, candidate);
    if (b) {
      stats.candidate_shots++;
      const [x, y] = launchCell(o.me, b.delay);
      if (contact(frames, tiles, o.tick + b.delay, seat, x, y, b.dir)) stats.candidate_contacts++;
    }
  }
  return {stats, observe};
}

function readTrace(file) {
  const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  const [meta, ...records] = lines.map(line => JSON.parse(line));
  const done = records.at(-1);
  assert.equal(meta.schema, 'agent-tournament.training-export.v2');
  assert.equal(meta.game_id, 'tank');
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
  assert.equal(records.filter(row => row.type === 'outcome').length, 1);
  assert.equal(records.filter(row => row.type === 'export_complete').length, 1);
  assert(records.every(row => 'observation' in row || ['outcome', 'export_complete'].includes(row.type)));
  for (const [row] of rows) assert.equal(row.seat, version.seat);
  return {meta, version, rows: rows.map(([row]) => row)};
}

function replay(file, script, sourceHash, geometry) {
  const {meta, version, rows} = readTrace(file);
  const act = script.runInNewContext({});
  const probe = geometry ? geometryProbe(file, meta, version.seat) : null;
  const out = {
    job: meta.job_id, observed_source: version.source_hash, calls: rows.length, differing_commands: 0,
    recorded_fire_while_cooling: 0, candidate_fire_while_cooling: 0, candidate_fire: 0,
    candidate_movement: 0, node_ms: 0,
  };
  for (const row of rows) {
    const o = row.observation, start = performance.now();
    const candidate = act(o);
    out.node_ms += performance.now() - start;
    validate(candidate, o.first);
    if (probe) probe.observe(o, row.action?.commands || [], candidate.commands);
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
  if (probe) out.frozen_geometry = probe.stats;
  return out;
}

function main() {
  const args = process.argv.slice(2);
  const geometry = args[0] === '--geometry';
  if (geometry) args.shift();
  const [file, ...traces] = args;
  if (!file || traces.length === 0) {
    console.error('Usage: node check-tank-trace.cjs [--geometry] AGENT.js TRACE.jsonl [...]');
    process.exitCode = 2;
    return;
  }
  const source = fs.readFileSync(file);
  const script = new vm.Script(source.toString('utf8') + '\nact', { filename: file });
  const sha = hash(source);
  console.log(JSON.stringify({ candidate_sha256: sha, traces: traces.map(trace => replay(trace, script, sha, geometry)) }, null, 2));
}

module.exports = {hash, pack, validate, readTrace, gunPlan};
if (require.main === module) main();
