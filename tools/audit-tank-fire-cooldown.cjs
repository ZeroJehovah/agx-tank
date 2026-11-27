// Filter fixed-input shot proposals by cooldown; never resimulate a match.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {readTrace, gunPlan} = require('./check-tank-trace.cjs');
const {pinned, compare} = require('./compare-tank-versions.cjs');

const COOLDOWN = 5;
const limitation = 'Greedy cooldown filtering of fixed recorded-input proposals only. Recorded life resets are retained. '
  + 'Policies are not reevaluated after a suppressed shot; ammunition, movement, turret state, deaths, opponents and hits '
  + 'are not resimulated. Counts are not executable-shot or net-hit estimates.';

function shotAt(observation, action) {
  const count = action.commands.filter(c => c.type === 'fire').length;
  if (!count) return null;
  assert.equal(count, 1, 'Multiple fire commands in one package are unsupported');
  const plan = gunPlan(observation, action.commands);
  assert(plan, 'Cannot infer a fire tick behind a body command');
  assert(Number.isInteger(observation.me.deaths) && observation.me.deaths >= 0, 'Missing recorded life identity');
  return {tick: observation.tick + plan.delay, dir: plan.dir,
    life: observation.me.deaths, observation_tick: observation.tick};
}

function filterCooldown(proposals) {
  const accepted = [], conflicts = [];
  let last = null;
  for (const shot of proposals) {
    assert(Number.isInteger(shot.tick) && Number.isInteger(shot.life));
    if (last) assert(shot.life >= last.life && (shot.life > last.life || shot.tick >= last.tick),
      'Shot proposals must be in chronological order');
    if (last && shot.life === last.life && shot.tick < last.tick + COOLDOWN) {
      conflicts.push({shot, previous_accepted_shot: last, ready_at: last.tick + COOLDOWN});
    } else {
      accepted.push(shot);
      last = shot;
    }
  }
  return {accepted, conflicts};
}

const shotKey = s => `${s.life}:${s.tick}:${s.dir}`;

function audit(file, baseline, candidate) {
  // This validates the complete trace, pinned source and every recorded action.
  const comparison = compare(file, baseline, [candidate]);
  const {meta, version, rows} = readTrace(file);
  const changes = new Map(comparison.changes.map(c => [c.tick, c.candidates[candidate.name]]));
  const replayFile = path.resolve(path.dirname(file), '../replays', meta.job_id + '.json');
  const replay = JSON.parse(fs.readFileSync(replayFile, 'utf8'));
  assert(replay.complete && replay.streams.public_frames.at(-1).final, 'Incomplete replay');
  assert.equal(replay.descriptor.job_id, meta.job_id);
  assert.equal(replay.descriptor.rules_version, meta.rules_version);
  const recorded = replay.streams.public_events.filter(r => r.event.type === 'shot' && r.event.seat === version.seat);
  const hitIDs = new Set(replay.streams.public_events.filter(r => r.event.type === 'hit'
    && r.event.source === 'shell' && r.event.shooter === version.seat && r.event.target !== version.seat)
    .map(r => r.event.id));
  const baselineShots = [], candidateShots = [];
  for (const row of rows) {
    const original = shotAt(row.observation, row.action);
    if (original) baselineShots.push(original);
    const changed = shotAt(row.observation, changes.get(row.observation.tick) || row.action);
    if (changed) candidateShots.push(changed);
  }
  assert.equal(baselineShots.length, recorded.length, 'Recorded shot count differs from baseline packages');
  const ordered = shots => shots.sort((a, b) => a.life - b.life || a.tick - b.tick);
  ordered(baselineShots); ordered(candidateShots);
  const baselineByKey = new Map();
  for (let i = 0; i < baselineShots.length; i++) {
    const shot = baselineShots[i], actual = recorded[i];
    assert.equal(shot.tick, actual.frame, 'Baseline fire tick differs from referee event');
    assert.equal(shot.dir, actual.event.dir, 'Baseline fire direction differs from referee event');
    baselineByKey.set(shotKey(shot), {...shot, shell_id: actual.event.shell_id,
      recorded_enemy_hit: hitIDs.has(actual.event.shell_id)});
  }
  assert.equal(filterCooldown(baselineShots).conflicts.length, 0, 'Cooldown model contradicts recorded shots');
  const schedule = filterCooldown(candidateShots);
  const rawKeys = new Set(candidateShots.map(shotKey)), acceptedKeys = new Set(schedule.accepted.map(shotKey));
  const omitted = [], displaced = [];
  for (const [key, shot] of baselineByKey) {
    if (!rawKeys.has(key)) omitted.push(shot);
    else if (!acceptedKeys.has(key)) displaced.push(shot);
  }
  const added = schedule.accepted.filter(s => !baselineByKey.has(shotKey(s)));
  const retained = schedule.accepted.length - added.length;
  return {job: meta.job_id, seat: version.seat, calls: rows.length, baseline_reproduced: true,
    baseline_shots: baselineShots.length, raw_candidate_shots: candidateShots.length,
    accepted_by_cooldown: schedule.accepted.length, conflicts: schedule.conflicts.length,
    retained_baseline_shots: retained, added_accepted_proposals: added.length,
    omitted_baseline_shots: omitted.length, displaced_baseline_shots: displaced.length,
    displaced_recorded_enemy_hits: displaced.filter(s => s.recorded_enemy_hit).length,
    details: {added, omitted, displaced, conflicts: schedule.conflicts}};
}

function main(args) {
  let baselineRef, candidateRef;
  const files = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') { files.push(...args.slice(i + 1)); break; }
    if (args[i] === '--baseline') { assert(!baselineRef && args[i + 1]); baselineRef = args[++i]; }
    else if (args[i] === '--candidate') { assert(!candidateRef && args[i + 1]); candidateRef = args[++i]; }
    else throw new Error('Use -- before trace paths');
  }
  assert(baselineRef && candidateRef && files.length,
    'Usage: node audit-tank-fire-cooldown.cjs --baseline COMMIT --candidate COMMIT -- TRACE.jsonl [...]');
  const baseline = pinned('baseline', baselineRef), candidate = pinned('candidate', candidateRef);
  const traces = files.map(file => audit(file, baseline, candidate));
  assert.equal(new Set(traces.map(t => `${t.job}:${t.seat}`)).size, traces.length, 'Duplicate trace');
  const totals = Object.fromEntries(Object.keys(traces[0]).filter(k => typeof traces[0][k] === 'number' && k !== 'seat')
    .map(k => [k, traces.reduce((sum, trace) => sum + trace[k], 0)]));
  const describe = ({script, ...p}) => p;
  console.log(JSON.stringify({baseline: describe(baseline), candidate: describe(candidate),
    cooldown_ticks: COOLDOWN, limitation, totals, traces}, null, 2));
}

module.exports = {shotAt, filterCooldown, audit};
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (err) { console.error(err.message); process.exitCode = 1; }
}
