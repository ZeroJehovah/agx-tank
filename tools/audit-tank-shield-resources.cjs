// Audit fixed shield proposals against recorded cooldown and damage events.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {readTrace} = require('./check-tank-trace.cjs');
const {pinned, compare} = require('./compare-tank-versions.cjs');
const {filterRecordedLifetime} = require('./audit-tank-fire-cooldown.cjs');

function skillAt(o, action) {
  const count = action.commands.filter(c => c.type === 'skill').length;
  assert(count <= 1, 'Multiple skill commands in one packet are unsupported');
  if (!count) return null;
  let delay = 0, currentBodyUsed = false;
  for (const c of action.commands) {
    if (c.type === 'skill') return {tick: o.tick + delay, life: o.me.deaths, observation_tick: o.tick};
    if (['aim', 'fire', 'bomb'].includes(c.type)) delay++;
    else {
      // One ready stationary turn/wait shares the current tick with its first
      // gun command. It does not delay that gun lane; later bodies are unknown.
      assert(['turn', 'wait'].includes(c.type) && o.me.moving === false && !currentBodyUsed && delay <= 1,
        'Cannot infer skill time behind a body command that is not ready in the current tick');
      currentBodyUsed = true;
    }
  }
}

function filterCooldown(proposals) {
  const accepted = [], rejected = [];
  let ready = 0, previous = -1;
  for (const p of proposals) {
    assert(p.tick >= previous, 'Skill proposals must be chronological');
    previous = p.tick;
    // Unlike ammunition/fire cooldown, this timer survives death and revival.
    if (p.tick >= ready) { accepted.push(p); ready = p.tick + 120; }
    else rejected.push({...p, ready_at: ready});
  }
  return {accepted, rejected};
}

function cooldownAt(tick, skills, afterUpdate = false) {
  const previous = skills.filter(s => afterUpdate ? s.tick <= tick : s.tick < tick).at(-1);
  return previous ? Math.max(0, previous.tick + 120 - tick - Number(afterUpdate)) : 0;
}

function spawnGuardTicks(replay, seat) {
  const frames = new Map(replay.streams.public_frames.map(f => [f.source_tick, f.state]));
  const events = replay.streams.public_events;
  const respawns = new Set(events.filter(e => e.event.type === 'respawn' && e.event.seat === seat).map(e => e.frame));
  const damageTicks = new Set(events.filter(e => ['hit', 'shield_block'].includes(e.event.type)
    && e.event.target === seat).map(e => e.frame));
  const covered = new Set();
  for (const tick of damageTicks) {
    const before = frames.get(Math.max(0, tick - 1))?.tanks.find(t => t.seat === seat);
    assert(before, `Missing pre-damage spawn protection at tick ${tick}`);
    // Damage happens before the end-of-tick decrement. The last protected
    // tick can have no guard in its post-update frame; a respawn starts it now.
    if (respawns.has(tick) || (before.effects?.spawn_guard || 0) > 0) covered.add(tick);
  }
  return covered;
}

function fixedAbsorption(skills, events, seat, guardTicks = new Set()) {
  const activation = new Set(skills.map(s => s.tick)), ticks = new Map();
  for (const e of events) {
    if (!ticks.has(e.frame)) ticks.set(e.frame, []);
    ticks.get(e.frame).push(e.event);
  }
  for (const start of activation) if (!ticks.has(start)) ticks.set(start, []);
  const absorbed = new Map();
  let expires = -1, hp = 0;
  for (const [tick, rows] of [...ticks].sort((a, b) => a[0] - b[0])) {
    if (activation.has(tick)) { expires = tick + 30; hp = 2; }
    const power = guardTicks.has(tick) ? 0 :
      rows.filter(e => e.type === 'hit' && e.target === seat).reduce((n, e) => n + e.damage, 0);
    const value = tick < expires ? Math.min(hp, power) : 0;
    hp -= value;
    if (value) absorbed.set(tick, value);
    // Capacity expires with this recorded life; cooldown does not reset.
    if (rows.some(e => e.type === 'kill' && e.victim === seat)) { hp = 0; expires = -1; }
  }
  return absorbed;
}

function audit(file, baseline, candidate) {
  const comparison = compare(file, baseline, [candidate]);
  const {meta, version, rows} = readTrace(file);
  const changes = new Map(comparison.changes.map(c => [c.tick, c.candidates[candidate.name]]));
  const replay = JSON.parse(fs.readFileSync(path.resolve(path.dirname(file), '../replays', meta.job_id + '.json')));
  assert(replay.complete && replay.streams.public_frames.at(-1).final);
  assert.equal(replay.descriptor.job_id, meta.job_id);
  assert.equal(replay.descriptor.rules_version, meta.rules_version);
  const proposals = [[], []];
  for (const row of rows) {
    const outputs = [row.action, changes.get(row.step) || row.action];
    for (let i = 0; i < 2; i++) {
      if (row.observation.first) assert((outputs[i].loadout || 'shield') === 'shield', 'This tool only audits shield loadouts');
      const skill = skillAt(row.observation, outputs[i]);
      if (skill) proposals[i].push(skill);
    }
  }
  const events = replay.streams.public_events;
  const deaths = events.filter(e => e.event.type === 'kill' && e.event.victim === version.seat).map(e => e.frame);
  const end = replay.streams.public_frames.at(-1).source_tick;
  const lifetime = proposals.map(p => filterRecordedLifetime(p, deaths, end));
  const schedules = lifetime.map(p => filterCooldown(p.active));
  const actual = events.filter(e => e.event.type === 'skill' && e.event.seat === version.seat && e.event.kind === 'shield');
  assert.deepEqual(schedules[0].accepted.map(s => s.tick), actual.map(e => e.frame), 'Original skill schedule does not match referee events');
  for (const row of rows) assert.equal(row.observation.me.skillCd,
    cooldownAt(row.step, schedules[0].accepted), `${meta.job_id}:${row.step} observed cooldown mismatch`);
  for (const frame of replay.streams.public_frames) {
    const tank = frame.state.tanks.find(t => t.seat === version.seat);
    assert.equal(tank.skill_cd, cooldownAt(frame.source_tick, schedules[0].accepted, true),
      `${meta.job_id}:${frame.source_tick} frame cooldown mismatch`);
  }
  const guardTicks = spawnGuardTicks(replay, version.seat);
  const absorbed = schedules.map(s => fixedAbsorption(s.accepted, events, version.seat, guardTicks));
  const recorded = new Map(), guardRecorded = new Map(), allRecorded = new Map();
  for (const e of events.filter(e => e.event.type === 'shield_block' && e.event.target === version.seat && e.event.absorbed > 0))
  {
    allRecorded.set(e.frame, (allRecorded.get(e.frame) || 0) + e.event.absorbed);
    const target = guardTicks.has(e.frame) ? guardRecorded : recorded;
    target.set(e.frame, (target.get(e.frame) || 0) + e.event.absorbed);
  }
  assert.deepEqual(absorbed[0], recorded, 'Original shield capacity does not reproduce referee absorption');
  const key = s => `${s.life}:${s.tick}`, old = new Set(schedules[0].accepted.map(key)), next = new Set(schedules[1].accepted.map(key));
  const added = schedules[1].accepted.filter(s => !old.has(key(s))), missing = schedules[0].accepted.filter(s => !next.has(key(s)));
  const increased = [], decreased = [];
  for (const tick of new Set([...absorbed[0].keys(), ...absorbed[1].keys()])) {
    const delta = (absorbed[1].get(tick) || 0) - (absorbed[0].get(tick) || 0);
    if (delta > 0) increased.push({tick, points: delta});
    if (delta < 0) decreased.push({tick, points: -delta});
  }
  return {job: meta.job_id, seat: version.seat, calls: rows.length, baseline_reproduced: true,
    verified_cooldown_frames: replay.streams.public_frames.length, baseline_accepted_skills: schedules[0].accepted.length,
    candidate_accepted_skills: schedules[1].accepted.length, candidate_cooldown_rejections: schedules[1].rejected.length,
    candidate_lifetime_cancellations: lifetime[1].canceled.length, accepted_added: added.length, accepted_parent_missing: missing.length,
    increased_fixed_absorption: increased.reduce((n, e) => n + e.points, 0), decreased_fixed_absorption: decreased.reduce((n, e) => n + e.points, 0),
    schedules, lifetime, capacity: {recorded: [...recorded], candidate: [...absorbed[1]], increased, decreased,
      spawn_guard: [...guardRecorded], all_recorded: [...allRecorded]}, added, missing};
}

function main(args) {
  let base, candidate;
  const files = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') { files.push(...args.slice(i + 1)); break; }
    if (args[i] === '--baseline') base = args[++i];
    else if (args[i] === '--candidate') candidate = args[++i];
    else throw new Error('Use -- before trace paths');
  }
  assert(base && candidate && files.length, 'Usage: audit-tank-shield-resources.cjs --baseline COMMIT --candidate COMMIT -- TRACE.jsonl [...]');
  const baselinePolicy = pinned('baseline', base), candidatePolicy = pinned('candidate', candidate);
  const traces = files.map(file => audit(file, baselinePolicy, candidatePolicy));
  const describe = ({script, ...p}) => p;
  console.log(JSON.stringify({baseline: describe(baselinePolicy), candidate: describe(candidatePolicy), traces,
    limitation: 'Fixed original-input skill proposals retain original hits and deaths. Shield cooldown survives revival; '
      + 'capacity is limited to two points and thirty ticks; original spawn protection is separated and does not spend active capacity. '
      + 'No resource feedback, new movement, survival or ranks are simulated.'}, null, 2));
}

module.exports = {skillAt, filterCooldown, cooldownAt, spawnGuardTicks, fixedAbsorption, audit};
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
