// Audit fixed shot proposals with original life and ammunition-pickup events.
// This is a resource schedule, not a counterfactual match simulation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {readTrace} = require('./check-tank-trace.cjs');
const {pinned, compare} = require('./compare-tank-versions.cjs');
const {shotAt, filterCooldown, filterRecordedLifetime, matchRecordedShots} = require('./audit-tank-fire-cooldown.cjs');

const limitation = 'Fixed recorded-input shot proposals with original deaths, respawns and ammo pickups. '
  + 'Ammunition, reload and gun cooldown are advanced, but the policy is not called again with those changed resources. '
  + 'Movement, turret, opponents, damage, pickup eligibility and new callbacks are not recomputed. '
  + 'Accepted counts are conditional resource schedules, not executable shots, actual hits or net gains.';
const shotKey = s => `${s.life}:${s.tick}:${s.dir}`;
const initialResources = tank => ({ammo: tank.ammo, reload: tank.reload || 0,
  cooldown: tank.fire_cd, alive: tank.alive, life: tank.deaths});

// Referee event ordering is independently checked against every original frame:
// fire, ammo pickup, projectile death, then cooldown and living-tank reload.
// A failed fire consumes no ammo and starts no new cooldown. Reload completes
// at tick end, so it cannot supply a shot earlier in the same tick.
function resourceStep(previous, {shots = [], respawn = false, ammoPickup = false, death = false}) {
  let state = {...previous};
  const accepted = [], rejected = [];
  if (respawn) {
    assert(!state.alive, 'Cannot respawn a living tank');
    state = {...state, ammo: 4, reload: 0, cooldown: 0, alive: true};
  }
  for (const shot of shots) {
    assert.equal(shot.life, state.life, 'Shot life contradicts original death/respawn timeline');
    const reasons = [];
    if (!state.alive) reasons.push('recorded_dead');
    if (state.cooldown > 0) reasons.push('cooldown');
    if (state.ammo < 1) reasons.push('ammo');
    const resources = {ammo: state.ammo, reload: state.reload, cooldown: state.cooldown};
    if (reasons.length) rejected.push({shot, reasons, resources});
    else {
      accepted.push({...shot, resources_before: resources});
      state.ammo--;
      state.cooldown = 5;
      if (!state.reload) state.reload = 12;
    }
  }
  if (ammoPickup) { state.ammo = 4; state.reload = 0; }
  if (death) {
    assert(state.alive, 'Cannot kill an already dead tank');
    state.alive = false;
    state.life++;
  }
  // Gun cooldown continues during the death interval; reload is frozen.
  state.cooldown = Math.max(0, state.cooldown - 1);
  if (state.alive) {
    if (state.ammo < 4) {
      if (!state.reload) state.reload = 12;
      state.reload--;
      if (!state.reload) {
        state.ammo++;
        if (state.ammo < 4) state.reload = 12;
      }
    } else state.reload = 0;
  }
  assert(Number.isInteger(state.ammo) && state.ammo >= 0 && state.ammo <= 4);
  assert(Number.isInteger(state.reload) && state.reload >= 0 && state.reload <= 12);
  return {state, accepted, rejected};
}

function timeline(replay, seat) {
  const frames = new Map(replay.streams.public_frames.map(f => [f.source_tick, f.state.tanks.find(t => t.seat === seat)]));
  const finalTick = replay.streams.public_frames.at(-1).source_tick;
  assert.equal(frames.size, finalTick + 1, 'Resource validation requires every original tick');
  const events = new Map();
  for (const row of replay.streams.public_events) {
    const e = row.event;
    if (e.seat !== seat && e.victim !== seat) continue;
    if (!events.has(row.frame)) events.set(row.frame, []);
    events.get(row.frame).push(e);
  }
  const ticks = [];
  for (let tick = 1; tick <= finalTick; tick++) {
    const ev = events.get(tick) || [], actual = frames.get(tick);
    assert(actual, `Missing public tank state at tick ${tick}`);
    ticks.push({tick, actual: initialResources(actual),
      respawn: ev.some(e => e.type === 'respawn' && e.seat === seat),
      death: ev.some(e => e.type === 'kill' && e.victim === seat),
      ammoPickup: ev.some(e => e.type === 'pickup' && e.seat === seat && e.kind === 'ammo')});
  }
  return {initial: initialResources(frames.get(0)), ticks, finalTick};
}

function scheduleResources(recorded, shots, verifyOriginal = false) {
  let state = {...recorded.initial}, index = 0;
  const accepted = [], rejected = [];
  for (const tick of recorded.ticks) {
    const now = [];
    while (index < shots.length && shots[index].tick === tick.tick) now.push(shots[index++]);
    assert(index >= shots.length || shots[index].tick > tick.tick, 'Proposals must be ordered and inside the timeline');
    const next = resourceStep(state, {...tick, shots: now});
    state = next.state;
    accepted.push(...next.accepted); rejected.push(...next.rejected);
    if (verifyOriginal) assert.deepEqual(state, tick.actual, `Original resources disagree at tick ${tick.tick}`);
  }
  assert.equal(index, shots.length, 'Shot falls outside original match');
  return {accepted, rejected};
}

function audit(file, baseline, candidate) {
  const comparison = compare(file, baseline, [candidate]);
  const {meta, version, rows} = readTrace(file);
  const replay = JSON.parse(fs.readFileSync(path.resolve(path.dirname(file), '../replays', meta.job_id + '.json'), 'utf8'));
  assert(replay.complete && replay.streams.public_frames.at(-1).final, 'Incomplete replay');
  assert.equal(replay.descriptor.job_id, meta.job_id);
  assert.equal(replay.descriptor.rules_version, meta.rules_version);
  const changes = new Map(comparison.changes.map(c => [c.tick, c.candidates[candidate.name]]));
  const original = [], proposals = [];
  for (const row of rows) {
    const a = shotAt(row.observation, row.action);
    const b = shotAt(row.observation, changes.get(row.step) || row.action);
    if (a) original.push(a);
    if (b) proposals.push(b);
  }
  const order = shots => shots.sort((a, b) => a.tick - b.tick || a.life - b.life);
  order(original); order(proposals);
  const recorded = timeline(replay, version.seat);
  const deaths = recorded.ticks.filter(t => t.death).map(t => t.tick);
  const originalLife = filterRecordedLifetime(original, deaths, recorded.finalTick);
  const candidateLife = filterRecordedLifetime(proposals, deaths, recorded.finalTick);
  const base = scheduleResources(recorded, originalLife.active, true);
  const actualShots = replay.streams.public_events.filter(e => e.event.type === 'shot' && e.event.seat === version.seat);
  matchRecordedShots(base.accepted, actualShots);
  const enemyHits = new Set(replay.streams.public_events.filter(e => e.event.type === 'hit' && e.event.source === 'shell'
    && e.event.shooter === version.seat && e.event.target !== version.seat).map(e => e.event.id));
  const originalByKey = new Map(base.accepted.map((s, i) => [shotKey(s), {...s,
    shell_id: actualShots[i].event.shell_id, recorded_enemy_hit: enemyHits.has(actualShots[i].event.shell_id)}]));
  const candidateSchedule = scheduleResources(recorded, candidateLife.active);
  const cooldown = filterCooldown(candidateLife.active);
  const rawKeys = new Set(candidateLife.active.map(shotKey)), acceptedKeys = new Set(candidateSchedule.accepted.map(shotKey));
  const cooldownKeys = new Set(cooldown.accepted.map(shotKey));
  const omitted = [], displaced = [];
  for (const [key, s] of originalByKey) {
    if (!rawKeys.has(key)) omitted.push(s);
    else if (!acceptedKeys.has(key)) displaced.push(s);
  }
  const added = candidateSchedule.accepted.filter(s => !originalByKey.has(shotKey(s)));
  const unavailableAfterCooldownOnly = cooldown.accepted.filter(s => !acceptedKeys.has(shotKey(s)));
  const restoredAfterCooldownOnly = candidateSchedule.accepted.filter(s => !cooldownKeys.has(shotKey(s)));
  return {job: meta.job_id, seat: version.seat, calls: rows.length, baseline_reproduced: true,
    baseline_resource_ticks_verified: recorded.ticks.length,
    baseline_shots: base.accepted.length, baseline_rejected_proposals: base.rejected.length,
    raw_candidate_shots: proposals.length, candidate_canceled_by_recorded_lifetime: candidateLife.canceled.length,
    accepted_under_fixed_resources: candidateSchedule.accepted.length,
    rejected_proposals: candidateSchedule.rejected.length,
    rejected_for_ammo: candidateSchedule.rejected.filter(r => r.reasons.includes('ammo')).length,
    rejected_for_cooldown: candidateSchedule.rejected.filter(r => r.reasons.includes('cooldown')).length,
    retained_baseline_shots: candidateSchedule.accepted.length - added.length,
    added_accepted_proposals: added.length, omitted_baseline_shots: omitted.length, displaced_baseline_shots: displaced.length,
    displaced_recorded_enemy_hits: displaced.filter(s => s.recorded_enemy_hit).length,
    unavailable_after_cooldown_only: unavailableAfterCooldownOnly.length,
    restored_after_cooldown_only: restoredAfterCooldownOnly.length,
    details: {added, omitted, displaced, accepted: candidateSchedule.accepted, rejected: candidateSchedule.rejected,
      canceled: candidateLife.canceled, baseline_rejected: base.rejected,
      unavailable_after_cooldown_only: unavailableAfterCooldownOnly, restored_after_cooldown_only: restoredAfterCooldownOnly}};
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
    'Usage: node audit-tank-fire-resources.cjs --baseline COMMIT --candidate COMMIT -- TRACE.jsonl [...]');
  const baseline = pinned('baseline', baselineRef), candidate = pinned('candidate', candidateRef);
  const traces = files.map(file => audit(file, baseline, candidate));
  assert.equal(new Set(traces.map(t => `${t.job}:${t.seat}`)).size, traces.length, 'Duplicate trace');
  const totals = Object.fromEntries(Object.keys(traces[0]).filter(k => typeof traces[0][k] === 'number' && k !== 'seat')
    .map(k => [k, traces.reduce((sum, t) => sum + t[k], 0)]));
  const describe = ({script, ...p}) => p;
  console.log(JSON.stringify({baseline: describe(baseline), candidate: describe(candidate), limitation, totals, traces}, null, 2));
}

module.exports = {resourceStep, timeline, scheduleResources, audit};
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (err) { console.error(err.message); process.exitCode = 1; }
}
