#!/usr/bin/env node
'use strict';
// Paired whole-game experiments under the documented local approximation.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {Arena,fromReplay}=require('./tank-arena.cjs');
function option(name, fallback) {
  const index=process.argv.indexOf(name);return index<0?fallback:process.argv[index+1];
}
const baselineRef=option('--baseline','08f5d62');
const baseline=execFileSync('git',['-C',path.resolve(__dirname,'..'),'show',baselineRef+':agents/tank/agent.js'],{encoding:'utf8'});
const candidatePath=option('--candidate',path.resolve(__dirname,'../agents/tank/agent.js'));
const candidate=fs.readFileSync(candidatePath,'utf8');
const maps=JSON.parse(fs.readFileSync(option('--maps'),'utf8'));
const references=JSON.parse(fs.readFileSync(option('--references'),'utf8'));
const output=option('--output'), seats=Number(option('--seats','4'));
const mirror=process.argv.includes('--mirror');
const names=Object.keys(references), games=[];
const hash=source=>crypto.createHash('sha256').update(source).digest('hex');
function summary(which) {
  const rows=games.map(g=>g[which].tanks[g.seat]),n=rows.length;
  return {games:n,wins:rows.filter(r=>r.rank===1).length,fourths:rows.filter(r=>r.rank===4).length,
    winRate:rows.filter(r=>r.rank===1).length/n,meanRank:rows.reduce((s,r)=>s+r.rank,0)/n,
    meanScore:rows.reduce((s,r)=>s+r.score,0)/n,meanStars:rows.reduce((s,r)=>s+r.stars,0)/n,
    meanSurvival:rows.reduce((s,r)=>s+r.survival,0)/n,faults:rows.reduce((s,r)=>s+r.faults,0),
    maxGameCpuMs:Math.max(...rows.map(r=>r.cpuMs))};
}
function save() {
  const delta=games.map(g=>g.baseline.tanks[g.seat].rank-g.candidate.tanks[g.seat].rank);
  const report={model:'local-rsi-tank-3.1-approximation-v1',baselineRef,baselineSha256:hash(baseline),
    candidateSha256:hash(candidate),engineSha256:hash(fs.readFileSync(path.join(__dirname,'tank-arena.cjs'),'utf8')),
    opponents:mirror?'three V16 copies':names,maps:maps.length,
    summary:{baseline:summary('baseline'),candidate:summary('candidate'),
      better:delta.filter(d=>d>0).length,worse:delta.filter(d=>d<0).length,equal:delta.filter(d=>d===0).length},games,
    limitation:'Local model, not AGX authority. Terrain maps and supply site schedules come from public replays. '+
      'All four policies react to the new state; no recorded opponent actions or future observations are injected. '+
      'Supply generation, collision and visibility details may differ from AGX. Formal ladder results remain required.'};
  fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');return report.summary;
}
for (let index=0;index<maps.length;index++) for(let seat=0;seat<seats;seat++) {
  const descriptor=maps[index],seed=descriptor.seed??(index+1)*7919;
  const config=fromReplay(descriptor.replay);
  const opponents=Array.from({length:4},(_,s)=>mirror?baseline:references[names[(index+s)%names.length]]);
  const pair={map:descriptor.replay,seed,seat};
  for(const [name,source] of [['baseline',baseline],['candidate',candidate]]) {
    const sources=[...opponents];sources[seat]=source;
    pair[name]=new Arena({...config,sources,seed,maxTicks:1200}).run();
  }
  games.push(pair);
  const b=pair.baseline.tanks[seat],c=pair.candidate.tanks[seat];
  console.log(JSON.stringify({game:games.length,map:index+1,seat,baseline:[b.rank,b.score,b.survival],candidate:[c.rank,c.score,c.survival]}));
  save();
}
console.log(JSON.stringify(save()));
