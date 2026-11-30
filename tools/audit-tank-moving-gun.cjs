#!/usr/bin/env node
'use strict';
// Check optional interleaved guns on recorded inputs. This never substitutes
// changed resources or public replay information into a policy observation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {pinned} = require('./compare-tank-versions.cjs');
const {readTrace,validate,hash} = require('./check-tank-trace.cjs');
const {shotAt,filterRecordedLifetime,matchRecordedShots} = require('./audit-tank-fire-cooldown.cjs');
const {timeline,scheduleResources} = require('./audit-tank-fire-resources.cjs');
const gun = c => ['aim','fire','skill','bomb'].includes(c.type);
const plain = value => JSON.parse(JSON.stringify(value));
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const key = shot => `${shot.life}:${shot.tick}:${shot.dir}`;

// Ordered queues stop at the first unavailable lane. A move occupies the
// body for three ticks; its last movement tick still blocks a new body command.
function queuePlan(me, commands) {
  assert(!me.effects?.boost, 'Optional moving guns exclude boost');
  let remaining=me.moving?Math.round(3*Math.hypot(me.cell[0]+.5-me.x,me.cell[1]+.5-me.y)):0;
  let index=0,dir=me.turret;
  const body=[],shots=[];
  for(let delay=0;index<commands.length;delay++) {
    assert(delay<64,'Unbounded command schedule');
    let usedBody=false,usedGun=false;
    while(index<commands.length) {
      const command=commands[index],isGun=gun(command);
      if(isGun?usedGun:usedBody||remaining>0) break;
      index++;
      if(isGun) {
        usedGun=true;
        if(command.type==='aim')dir=command.dir;
        if(command.type==='fire')shots.push({delay,dir});
      } else {
        assert(['go','turn','wait'].includes(command.type));
        body.push({delay,command});usedBody=true;
        // Assume a legal new step for this schedule comparison. Rejected
        // commands may shorten a later queue; they are not invented successes.
        if(command.type==='go')remaining=3;
      }
    }
    if(remaining>0)remaining--;
  }
  return {body,shots};
}

function audit(file,baseline,candidate) {
  const {meta,version,rows}=readTrace(file);
  assert.equal(version.source_hash,baseline.source_sha256,'Require the executed baseline source');
  const replay=JSON.parse(fs.readFileSync(path.resolve(path.dirname(file),'../replays',meta.job_id+'.json')));
  assert(replay.complete&&replay.streams.public_frames.at(-1).final);
  const baseAct=baseline.script.runInNewContext({}),act=candidate.script.runInNewContext({});
  const original=[],proposals=[],changes=[];
  for(const row of rows) {
    const o=row.observation,before=plain(baseAct(structuredClone(o))),after=plain(act(structuredClone(o)));
    assert.deepEqual(before,row.action,`${meta.job_id}:${row.step}: frozen action`);
    validate(after,o.first);
    const existing=shotAt(o,before);if(existing)original.push(existing);
    if(equal(before,after)) {if(existing)proposals.push(existing);continue;}
    assert(!before.commands.some(gun),'A changed packet must have idle original guns');
    assert(o.me.hp>=2&&!o.me.effects?.boost&&o.me.fireCd===0&&o.me.ammo>=1);
    assert.deepEqual(before.commands,after.commands.filter(c=>!gun(c)),'Body command sequence changed');
    assert.deepEqual(before.speech,after.speech);assert.equal(before.loadout,after.loadout);
    const a=queuePlan(o.me,before.commands),b=queuePlan(o.me,after.commands);
    assert.deepEqual(a.body,b.body,'Optional guns delayed a body command');
    assert.equal(b.shots.length,1);assert.equal(b.shots[0].delay,1);
    const shot={tick:o.tick+1,dir:b.shots[0].dir,life:o.me.deaths,observation_tick:o.tick};
    proposals.push(shot);
    changes.push({tick:o.tick,before,after,body_schedule:a.body,shot});
  }
  const recorded=timeline(replay,version.seat),deaths=recorded.ticks.filter(t=>t.death).map(t=>t.tick);
  const sort=shots=>shots.sort((a,b)=>a.tick-b.tick||a.life-b.life);
  const oldLife=filterRecordedLifetime(sort(original),deaths,recorded.finalTick);
  const newLife=filterRecordedLifetime(sort(proposals),deaths,recorded.finalTick);
  const base=scheduleResources(recorded,oldLife.active,true),changed=scheduleResources(recorded,newLife.active);
  const shots=replay.streams.public_events.filter(r=>r.event.type==='shot'&&r.event.seat===version.seat);
  matchRecordedShots(base.accepted,shots);
  const enemyHits=new Set(replay.streams.public_events.filter(r=>r.event.type==='hit'&&r.event.source==='shell'&&
    r.event.shooter===version.seat&&r.event.target!==version.seat).map(r=>r.event.id));
  const originalByKey=new Map(base.accepted.map((s,i)=>[key(s),{...s,shell_id:shots[i].event.shell_id,
    recorded_enemy_hit:enemyHits.has(shots[i].event.shell_id)}]));
  const accepted=new Set(changed.accepted.map(key));
  const displaced=Array.from(originalByKey.values()).filter(s=>!accepted.has(key(s)));
  return {job:meta.job_id,seat:version.seat,stats:{games:1,calls:rows.length,changed_packets:changes.length,
    body_schedules_preserved:changes.length,original_resource_ticks_verified:recorded.ticks.length,
    original_shots:base.accepted.length,added_accepted:changed.accepted.filter(s=>!originalByKey.has(key(s))).length,
    retained_original_shots:base.accepted.length-displaced.length,displaced_original_shots:displaced.length,
    displaced_recorded_enemy_hits:displaced.filter(s=>s.recorded_enemy_hit).length,
    rejected_proposals:changed.rejected.length,rejected_for_ammo:changed.rejected.filter(s=>s.reasons.includes('ammo')).length,
    rejected_for_cooldown:changed.rejected.filter(s=>s.reasons.includes('cooldown')).length,
    canceled_by_recorded_lifetime:newLife.canceled.length},changes,displaced,rejected:changed.rejected};
}
function main(args) {
  const [baselineRef,candidateFile,output,...files]=args;
  assert(baselineRef&&candidateFile&&output&&files.length,'BASELINE_REF CANDIDATE_FILE OUTPUT TRACE...');
  assert(!fs.existsSync(output),'Preserve existing audit outputs');
  const baseline=pinned('baseline',baselineRef),source=fs.readFileSync(candidateFile,'utf8');
  const candidate={source_sha256:hash(source),script:new vm.Script(source+'\nact')};
  const games=files.map(file=>audit(file,baseline,candidate));
  assert.equal(new Set(games.map(g=>g.job+':'+g.seat)).size,games.length);
  const stats=Object.fromEntries(Object.keys(games[0].stats).map(k=>[k,games.reduce((sum,g)=>sum+g.stats[k],0)]));
  const result={checked_at:new Date().toISOString(),baseline_commit:baseline.commit,
    baseline_sha256:baseline.source_sha256,candidate_sha256:candidate.source_sha256,stats,games,
    limitation:'Recorded observations and original deaths/pickups only. Body schedules assume legal go commands; '+
      'opponents, visibility, altered resources and future callbacks are not reevaluated. Resource acceptance is conditional, '+
      'and displaced recorded hits are historical labels rather than counterfactual damage or rank changes.'};
  fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(stats));
}
module.exports={queuePlan,audit};
if(require.main===module)main(process.argv.slice(2));
