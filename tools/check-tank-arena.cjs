#!/usr/bin/env node
'use strict';
// Compare one-tick projectile continuations against AGX public authority frames.
// Recorded tank positions are supplied here solely to calibrate local physics;
// paired arena matches do not use these positions or opponent action schedules.
const fs=require('node:fs');
const {Arena,fromReplay}=require('./tank-arena.cjs');
const wait='function act(){return {commands:[{type:"wait"}]};}';
const manifests=process.argv.slice(2,-1),output=process.argv.at(-1);
const descriptors=manifests.flatMap(f=>JSON.parse(fs.readFileSync(f,'utf8')));
const summary={games:0,ticks:0,recordedHits:0,predictedHits:0,matchedHits:0,
  recordedShellFrames:0,matchedShellFrames:0,missingShellFrames:0,extraShellFrames:0};
const examples=[];
for(const {replay:file} of descriptors) {
  const replay=JSON.parse(fs.readFileSync(file,'utf8'));
  const frames=new Map(replay.streams.public_frames.map(f=>[f.source_tick,f.state]));
  const events=new Map();
  for(const row of replay.streams.public_events) (events.get(row.frame)||events.set(row.frame,[]).get(row.frame)).push(row.event);
  const arena=new Arena({...fromReplay(file),sources:[wait,wait,wait,wait]});
  const tiles=arena.map.map(row=>[...row]),hardness=new Map(arena.hardness),born=new Map();
  summary.games++;
  for(let tick=1;tick<=replay.descriptor.steps;tick++) {
    const before=frames.get(tick-1),after=frames.get(tick),actual=events.get(tick)||[];
    arena.tick=tick;arena.map=tiles.map(row=>[...row]);arena.hardness=new Map(hardness);arena.events=[];arena.bombs=[];
    arena.shells=before.shells.map(s=>({...s,age:2*(tick-(born.get(s.id)??tick)),damage:s.kind==='pierce'?2:1,pierce:s.kind==='pierce'}));
    for(const shot of actual.filter(e=>e.type==='shot')) {
      born.set(shot.shell_id,tick);
      arena.shells.push({id:shot.shell_id,owner:shot.seat,x:shot.x,y:shot.y,dir:shot.dir,
        kind:shot.kind,bounces:0,age:0,damage:shot.kind==='pierce'?2:1,pierce:shot.kind==='pierce'});
    }
    arena.tanks.forEach((t,seat)=>Object.assign(t,{x:after.tanks[seat].x,y:after.tanks[seat].y,
      alive:before.tanks[seat].alive || actual.some(e=>e.type==='respawn'&&e.seat===seat)}));
    const hits=arena.tanks.map(()=>[]);arena.projectiles(hits);
    const expected=new Set(actual.filter(e=>e.type==='hit'&&e.source==='shell').map(e=>e.id+','+e.target));
    const predicted=new Set(hits.flat().map(e=>e.id+','+e.target));
    summary.ticks++;summary.recordedHits+=expected.size;summary.predictedHits+=predicted.size;
    for(const id of expected) {
      if(predicted.has(id))summary.matchedHits++;
      else if(examples.length<16)examples.push({file,tick,kind:'missed_hit',id});
    }
    for(const id of predicted) if(!expected.has(id)&&examples.length<16)examples.push({file,tick,kind:'extra_hit',id});
    const states=new Map(arena.shells.map(s=>[s.id,s]));
    const recorded=new Set(after.shells.map(s=>s.id));
    for(const s of after.shells) {
      summary.recordedShellFrames++;const p=states.get(s.id);
      if(p && Math.abs(p.x-s.x)<.002 && Math.abs(p.y-s.y)<.002 && p.dir===s.dir)summary.matchedShellFrames++;
      else {summary.missingShellFrames++;if(examples.length<16)examples.push({file,tick,kind:'shell_state',id:s.id,expected:s,predicted:p});}
    }
    summary.extraShellFrames+=arena.shells.filter(s=>!recorded.has(s.id)).length;
    for(const e of actual) {
      if(e.type==='terrain_damaged')hardness.set(e.i+','+e.j,e.hp);
      if(e.type==='terrain_destroyed'){tiles[e.j][e.i]='.';hardness.delete(e.i+','+e.j);}
    }
  }
}
const result={summary,examples,limitation:'One-tick physics calibration with recorded movement. '+
  'This does not validate the complete local engine, hidden visibility, supply generation, or altered game outcomes.'};
fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(summary));
