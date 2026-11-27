// Filter fixed-input shot proposals by cooldown; never resimulate a match.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {readTrace, gunPlan} = require('./check-tank-trace.cjs');
const {pinned, compare} = require('./compare-tank-versions.cjs');

const COOLDOWN = 5;
const limitation = 'Greedy cooldown filtering of fixed recorded-input proposals only. Recorded life resets are retained. '
  + 'Proposals scheduled after the recorded death of their life or after the final tick are excluded. '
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

function filterRecordedLifetime(proposals, deathTicks, finalTick) {
  assert(Number.isInteger(finalTick) && finalTick >= 0, 'Missing final replay tick');
  deathTicks.forEach((tick, i) => assert(Number.isInteger(tick) && tick <= finalTick &&
    tick >= 0 && (!i || tick > deathTicks[i - 1]), 'Invalid recorded death sequence'));
  const active = [], canceled = [];
  for (const shot of proposals) {
    assert(Number.isInteger(shot.life) && shot.life >= 0 && shot.life <= deathTicks.length,
      'Shot has no matching recorded life');
    assert(Number.isInteger(shot.observation_tick) && Number.isInteger(shot.tick) &&
      shot.tick >= shot.observation_tick && shot.observation_tick <= finalTick,
      'Invalid shot observation or launch tick');
    const death = deathTicks[shot.life];
    assert((shot.life === 0 || shot.observation_tick > deathTicks[shot.life - 1]) &&
      (death === undefined || shot.observation_tick <= death), 'Observation contradicts recorded life');
    // Commands execute before projectile damage in a tick. A same-tick shot
    // can launch; later queued gun commands are lost when this life ends.
    if (death !== undefined && shot.tick > death) {
      canceled.push({...shot, reason: 'recorded_death_before_launch', boundary_tick: death});
    } else if (shot.tick > finalTick) {
      canceled.push({...shot, reason: 'recorded_match_end_before_launch', boundary_tick: finalTick});
    } else active.push(shot);
  }
  return {active, canceled};
}

function matchRecordedShots(planned, recorded) {
  assert.equal(planned.length, recorded.length, 'Recorded shot count differs from live baseline proposals');
  for (let i = 0; i < planned.length; i++) {
    assert.equal(planned[i].tick, recorded[i].frame, 'Baseline fire tick differs from referee event');
    assert.equal(planned[i].dir, recorded[i].event.dir, 'Baseline fire direction differs from referee event');
  }
}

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
  const ordered = shots => shots.sort((a, b) => a.life - b.life || a.tick - b.tick);
  ordered(baselineShots); ordered(candidateShots);
  const deathTicks = replay.streams.public_events.filter(r => r.event.type === 'kill' &&
    r.event.victim === version.seat).map(r => r.frame);
  const finalTick = replay.streams.public_frames.at(-1).source_tick;
  const baselineLifetime = filterRecordedLifetime(baselineShots, deathTicks, finalTick);
  const candidateLifetime = filterRecordedLifetime(candidateShots, deathTicks, finalTick);
  matchRecordedShots(baselineLifetime.active, recorded);
  const baselineByKey = new Map();
  for (let i = 0; i < baselineLifetime.active.length; i++) {
    const shot = baselineLifetime.active[i], actual = recorded[i];
    baselineByKey.set(shotKey(shot), {...shot, shell_id: actual.event.shell_id,
      recorded_enemy_hit: hitIDs.has(actual.event.shell_id)});
  }
  assert.equal(filterCooldown(baselineLifetime.active).conflicts.length, 0, 'Cooldown model contradicts recorded shots');
  const schedule = filterCooldown(candidateLifetime.active);
  const rawKeys = new Set(candidateLifetime.active.map(shotKey)), acceptedKeys = new Set(schedule.accepted.map(shotKey));
  const omitted = [], displaced = [];
  for (const [key, shot] of baselineByKey) {
    if (!rawKeys.has(key)) omitted.push(shot);
    else if (!acceptedKeys.has(key)) displaced.push(shot);
  }
  const added = schedule.accepted.filter(s => !baselineByKey.has(shotKey(s)));
  const retained = schedule.accepted.length - added.length;
  return {job: meta.job_id, seat: version.seat, calls: rows.length, baseline_reproduced: true,
    baseline_shots: baselineLifetime.active.length, raw_baseline_proposals: baselineShots.length,
    raw_candidate_shots: candidateShots.length,
    candidate_proposals_within_recorded_lifetime: candidateLifetime.active.length,
    baseline_canceled_by_recorded_lifetime: baselineLifetime.canceled.length,
    candidate_canceled_by_recorded_lifetime: candidateLifetime.canceled.length,
    accepted_by_cooldown: schedule.accepted.length, conflicts: schedule.conflicts.length,
    retained_baseline_shots: retained, added_accepted_proposals: added.length,
    omitted_baseline_shots: omitted.length, displaced_baseline_shots: displaced.length,
    displaced_recorded_enemy_hits: displaced.filter(s => s.recorded_enemy_hit).length,
    details: {added, omitted, displaced, conflicts: schedule.conflicts,
      baseline_canceled: baselineLifetime.canceled, candidate_canceled: candidateLifetime.canceled}};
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

module.exports = {shotAt, filterCooldown, filterRecordedLifetime, matchRecordedShots, audit};
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (err) { console.error(err.message); process.exitCode = 1; }
}
