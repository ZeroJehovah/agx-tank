#!/usr/bin/env node
'use strict';

// Local, deterministic approximation of rsi-tank-3.1. It advances all four
// policies after every action; it is not the AGX authority or a replay player.
const fs = require('node:fs');
const vm = require('node:vm');
const {validate} = require('./check-tank-trace.cjs');
const D4 = [[0,-1],[1,0],[0,1],[-1,0]];
const D8 = [[0,-1],[1,-1],[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1]];
const GUN = new Set(['aim','fire','skill','bomb']);
const COOLDOWN = {shield:120, boost:100, cloak:140, repair:150, pierce:110};
const sq = (a,b) => (a.x-b.x)**2 + (a.y-b.y)**2;
function random(seed) {
  let state = seed >>> 0;
  return () => { state = (Math.imul(1664525,state) + 1013904223) >>> 0; return state / 4294967296; };
}
function policy(source, seed) {
  const context = vm.createContext({});
  const invoke = new vm.Script(source + '\nact').runInContext(context, {timeout:2000});
  context.localRandom = random(seed);
  new vm.Script('Math.random = localRandom').runInContext(context);
  return observation => {
    const result = JSON.parse(JSON.stringify(invoke(structuredClone(observation))));
    validate(result, observation.first);
    return result;
  };
}

class Arena {
  constructor({map, sources, seed=1, maxTicks=1200, lives=3, state, spawns, starSites, supplySchedule}) {
    this.map = map.map(row => row.split(''));
    this.size = map.length;
    this.maxTicks = maxTicks;
    this.rng = random(seed);
    this.tick = state?.tick || 0;
    this.version = 0;
    this.hardness = new Map();
    this.map.forEach((row,y) => row.forEach((tile,x) => {
      if (tile==='b' || tile==='m') this.hardness.set(x+','+y,tile==='b'?2:1);
    }));
    const n = this.size;
    this.spawns = spawns || [[2.5,2.5],[n-2.5,2.5],[n-2.5,n-2.5],[2.5,n-2.5]];
    this.starSites = starSites || [[n/2,n/2],[n/2,n/2-3],[n/2+3,n/2],[n/2,n/2+3],[n/2-3,n/2]];
    this.supplySchedule = supplySchedule;
    this.shells = structuredClone(state?.shells || []).map(s => ({...s,damage:s.kind==='pierce'?2:1,age:4}));
    this.bombs = structuredClone(state?.bombs || []);
    this.pickups = structuredClone(state?.pickups || []);
    this.nextId = Math.max(0,...this.shells.map(s=>s.id)) + 1;
    this.events = [];
    this.tanks = this.spawns.map(([x,y],seat) => ({seat,x,y,cell:[Math.floor(x),Math.floor(y)],
      hull:(seat+1)%4,turret:(seat*2+3)%8,hp:3,ammo:4,fireCd:0,reload:0,skill:'shield',skillCd:0,
      shieldHp:0,effects:{},pierce:false,bombCd:0,bombActive:false,lives,kills:0,deaths:0,stars:0,
      damageDealt:0,alive:true,queue:[],move:null,lastCall:-2,lastFire:-100,first:true,
      events:[],faults:0,calls:0,cpuMs:0,mapVersion:-1,eliminatedAt:null,
      ...structuredClone(state?.tanks?.[seat] || {})}));
    this.actors = sources.map((source,seat) => policy(source, seed*4+seat+1));
  }
  tile(x,y) { return this.map[y]?.[x] || 's'; }
  passable(x,y) { return ['.','g'].includes(this.tile(x,y)); }
  solid(x,y) { return ['s','b','m'].includes(this.tile(x,y)); }
  emit(event) { this.events.push({frame:this.tick,event}); }
  feedback(t,type,a,b) { t.events.push([type,a,b]); }
  reject(t,command,reason) {
    this.feedback(t,'rejected',command,reason);
    this.emit({type:'rejected',seat:t.seat,command,reason});
  }
  line(a,b) {
    const distance = Math.hypot(a.x-b.x,a.y-b.y), samples = Math.ceil(distance*4);
    for (let i=1;i<samples;i++) {
      const x=a.x+(b.x-a.x)*i/samples, y=a.y+(b.y-a.y)*i/samples;
      if (this.solid(Math.floor(x),Math.floor(y))) return false;
    }
    return true;
  }
  visible(me,target,tank=false) {
    const distance = Math.hypot(me.x-target.x,me.y-target.y);
    if (distance>8 || !this.line(me,target)) return false;
    if (tank && distance>1 && (target.effects.cloak ||
        (this.tile(Math.floor(target.x),Math.floor(target.y))==='g' && this.tick-target.lastFire>5))) return false;
    return true;
  }
  observation(t) {
    const effects = {...t.effects};
    const me = {seat:t.seat,x:t.x,y:t.y,cell:[...t.cell],moving:!!t.move,hull:t.hull,turret:t.turret,
      hp:t.hp,ammo:t.ammo,fireCd:t.fireCd,reload:t.reload,skill:t.skill,skillCd:t.skillCd,
      effects,shieldHp:t.shieldHp,pierce:t.pierce,bombCd:t.bombCd,bombActive:t.bombActive,
      lives:t.lives,score:this.score(t),kills:t.kills,deaths:t.deaths,stars:t.stars};
    const o = {tick:this.tick,first:t.first,size:this.size,center:[this.size/2,this.size/2],me,
      rivals:this.tanks.filter(r=>r!==t && r.alive && this.visible(t,r,true)).map(r=>({seat:r.seat,
        x:r.x,y:r.y,cell:[Math.floor(r.x),Math.floor(r.y)],moving:!!r.move,hull:r.hull,turret:r.turret,
        hp:r.hp,effects:{...r.effects}})),
      board:this.tanks.map(r=>[r.seat,this.score(r),r.lives,Number(r.alive)]),
      shells:this.shells.filter(s=>this.visible(t,s)).map(s=>[s.x,s.y,s.dir,s.owner]),
      pickups:this.pickups.map(p=>[p.kind,p.x,p.y]),
      bombs:this.bombs.filter(b=>b.owner===t.seat || this.visible(t,b)).map(b=>[b.x,b.y,b.fuse,b.owner]),
      events:t.events.splice(0)};
    if (t.mapVersion!==this.version) { o.map=this.map.map(row=>row.join('')); t.mapVersion=this.version; }
    return o;
  }
  decide(t, observation) {
      const start = performance.now();
      let result;
      try { result=this.actors[t.seat](observation); }
      catch(error) {
        t.faults++;t.disabled=true;t.first=false;t.queue=[];t.lastCall=this.tick;
        this.emit({type:'fault',seat:t.seat,message:error.message});return null;
      }
      t.cpuMs += performance.now()-start;
      t.calls++; t.lastCall=this.tick;
      if (t.first && result.loadout in COOLDOWN) t.skill=result.loadout;
      t.first=false; t.queue=result.commands;
  }
  commands(t) {
    let bodyUsed=false, gunUsed=false, gun=null;
    while (t.queue.length) {
      const command=t.queue[0], isGun=GUN.has(command.type);
      if (isGun ? gunUsed : bodyUsed || t.move) break;
      t.queue.shift();
      if (isGun) {
        gunUsed=true;
        if(command.type==='skill')this.gun(t,command);
        else gun=command;
        continue;
      }
      if (command.type==='turn') {
        t.hull=(t.hull+(command.side==='right'?1:3))%4;
        if (t.effects.boost) continue;
      } else if (command.type==='go') {
        const [dx,dy]=D4[t.hull], x=t.cell[0]+dx, y=t.cell[1]+dy;
        if (!this.passable(x,y)) this.reject(t,'go','blocked_terrain');
        else if (this.tanks.some(r=>r!==t && r.alive &&
          ((Math.floor(r.x)===x && Math.floor(r.y)===y) || (r.move && r.cell[0]===x && r.cell[1]===y))))
          this.reject(t,'go','blocked_tank');
        else { t.move={x0:t.x,y0:t.y,x:x+.5,y:y+.5,left:t.effects.boost?2:3,total:t.effects.boost?2:3}; t.cell=[x,y]; }
      }
      bodyUsed=true;
    }
    return gun;
  }
  move(t) {
    if (!t.move) return;
    const m=t.move, fraction=(m.total-m.left+1)/m.total;
    t.x=m.x0+(m.x-m.x0)*fraction; t.y=m.y0+(m.y-m.y0)*fraction;
    if (--m.left===0) t.move=null;
  }
  gun(t,c) {
    if (!c) return;
    if (c.type==='aim') t.turret=c.dir;
    else if (c.type==='fire') {
      if (t.fireCd>0) return this.reject(t,'fire','cooldown');
      if (!t.ammo) return this.reject(t,'fire','no_ammo');
      const origin=t.move ? [t.move.x0,t.move.y0] : [t.x,t.y];
      const shell={id:this.nextId++,owner:t.seat,x:origin[0],y:origin[1],dir:t.turret,
        bounces:0,kind:t.pierce?'pierce':'std',damage:t.pierce?2:1,pierce:t.pierce,age:0};
      t.ammo--; t.fireCd=5; if (!t.reload) t.reload=12;
      t.pierce=false; delete t.effects.pierce; delete t.effects.cloak; t.lastFire=this.tick;
      this.shells.push(shell);
      this.emit({type:'shot',seat:t.seat,shell_id:shell.id,x:shell.x,y:shell.y,dir:shell.dir,kind:shell.kind});
    } else if (c.type==='skill') {
      if (t.skillCd>0) return this.reject(t,'skill','cooldown');
      t.skillCd=COOLDOWN[t.skill];
      if (t.skill==='shield') { t.effects.shield=30; t.shieldHp=2; }
      else if (t.skill==='repair') t.hp=Math.min(3,t.hp+1);
      else if (t.skill==='pierce') { t.effects.pierce=60; t.pierce=true; }
      else t.effects[t.skill]=40;
      this.emit({type:'skill',seat:t.seat,kind:t.skill});
    } else if (c.type==='bomb') {
      if (t.bombCd>0 || t.bombActive) return this.reject(t,'bomb','cooldown');
      const b={id:this.nextId++,owner:t.seat,x:Math.floor(t.x)+.5,y:Math.floor(t.y)+.5,fuse:20};
      this.bombs.push(b); t.bombActive=true;
      this.emit({type:'bomb',seat:t.seat,x:b.x,y:b.y});
    }
  }
  damageTile(x,y,damage) {
    const id=x+','+y, tile=this.tile(x,y), hp=this.hardness.get(id);
    if (hp===undefined) return;
    if (hp<=damage) {
      this.map[y][x]='.'; this.hardness.delete(id); this.version++;
      this.emit({type:'terrain_destroyed',i:x,j:y,tile});
    } else { this.hardness.set(id,hp-damage); this.emit({type:'terrain_damaged',i:x,j:y,tile,hp:hp-damage}); }
  }
  advanceShell(s) {
    const [dx,dy]=D8[s.dir], x=s.x+dx/2, y=s.y+dy/2;
    const px=Math.floor(s.x+dx*1e-7),py=Math.floor(s.y+dy*1e-7);
    const nx=Math.floor(x+dx*1e-7),ny=Math.floor(y+dy*1e-7);
    const sx=this.solid(nx,py),sy=this.solid(px,ny),corner=px!==nx && py!==ny && sx && sy;
    if (this.solid(nx,ny) || corner) {
      const steel=this.tile(nx,ny)==='s' || (corner && !this.solid(nx,ny) &&
        (this.tile(nx,py)==='s' || this.tile(px,ny)==='s'));
      if (steel && dx && dy && s.bounces<2) {
        const vx=sx && !sy ? -dx : sy && !sx ? dx : -dx;
        const vy=sy && !sx ? -dy : sx && !sy ? dy : -dy;
        s.dir=D8.findIndex(d=>d[0]===vx && d[1]===vy); s.bounces++;
        s.x=x;s.y=y;
        this.emit({type:'ricochet',shell_id:s.id,x,y,dir:s.dir});
        return true;
      }
      this.damageTile(nx,ny,s.damage);
      if (s.pierce && !steel) { s.pierce=false; s.x=x;s.y=y; return true; }
      this.emit({type:'blocked',shell_id:s.id,x,y,tile:this.tile(nx,ny)}); return false;
    }
    s.x=x;s.y=y;return true;
  }
  projectiles(hits) {
    for (let half=0;half<2;half++) {
      this.shells=this.shells.filter(s=>{ s.age++; return s.age<=120 && this.advanceShell(s); });
      const removed=new Set();
      // Tank contact wins over a possible clash at the same half-step. AGX
      // can record two hits on one victim instead of canceling that pair.
      for (const s of this.shells) {
        const target=this.tanks.find(t=>t.alive && !(t.seat===s.owner && s.age<=4 && !s.bounces) && sq(t,s)<.25);
        if (target) { hits[target.seat].push({shooter:s.owner,target:target.seat,damage:s.damage,source:'shell',id:s.id}); removed.add(s); }
      }
      for (let i=0;i<this.shells.length;i++) for (let j=i+1;j<this.shells.length;j++) {
        const a=this.shells[i],b=this.shells[j];
        if (a.owner!==b.owner && !removed.has(a) && !removed.has(b) && sq(a,b)<.25) {
          removed.add(a);removed.add(b);
          this.emit({type:'clash',shell_ids:[a.id,b.id],x:(a.x+b.x)/2,y:(a.y+b.y)/2});
        }
      }
      this.shells=this.shells.filter(s=>!removed.has(s));
    }
    const pending=[];
    for (const b of this.bombs) {
      if (--b.fuse>0) {pending.push(b);continue;}
      const cells=[[Math.floor(b.x),Math.floor(b.y)]];
      for (const [dx,dy] of D4) for (let step=1;step<=2;step++) {
        const x=Math.floor(b.x)+dx*step,y=Math.floor(b.y)+dy*step;
        if (this.solid(x,y)) {this.damageTile(x,y,2);break;}
        cells.push([x,y]);
      }
      for (const t of this.tanks) if (t.alive && cells.some(([x,y])=>Math.abs(t.x-x-.5)<.5 && Math.abs(t.y-y-.5)<.5))
        hits[t.seat].push({shooter:b.owner,target:t.seat,damage:2,source:'bomb',id:b.id});
      this.tanks[b.owner].bombActive=false;this.tanks[b.owner].bombCd=40;
      this.emit({type:'explosion',owner:b.owner,x:b.x,y:b.y});
    }
    this.bombs=pending;
  }
  settle(hits) {
    const dead=[];
    for (const t of this.tanks) {
      let total=0; const killers=new Set();
      for (const hit of hits[t.seat]) {
        this.emit({type:'hit',...hit,x:t.x,y:t.y});
        let absorbed=t.effects.spawn_guard ? hit.damage : Math.min(t.shieldHp,hit.damage);
        if (absorbed) {
          if (!t.effects.spawn_guard) {t.shieldHp-=absorbed;if (!t.shieldHp) delete t.effects.shield;}
          this.emit({type:'shield_block',target:t.seat,x:t.x,y:t.y,absorbed});
        }
        const net=hit.damage-absorbed;
        this.feedback(t,'hit_taken',net,hit.shooter);
        this.feedback(this.tanks[hit.shooter],'hit_dealt',net,t.seat);
        this.tanks[hit.shooter].damageDealt+=net;
        total+=net;if (net && hit.shooter!==t.seat) killers.add(hit.shooter);
      }
      if (total>=t.hp && t.alive) dead.push({t,killers});
      else t.hp-=total;
    }
    for (const {t,killers} of dead) {
      for (const seat of killers) { this.tanks[seat].kills++;this.feedback(this.tanks[seat],'kill',t.seat,0); }
      this.emit({type:'kill',victim:t.seat,killer:[...killers][0]??null,killers:[...killers],x:t.x,y:t.y});
      t.hp=0;t.alive=false;t.lives--;t.deaths++;t.queue=[];t.move=null;t.effects={};t.shieldHp=0;t.pierce=false;
      this.feedback(t,'died',[...killers][0]??-1,t.lives);
      if (t.lives) t.respawnAt=this.tick+30;
      else {t.eliminatedAt=this.tick;this.emit({type:'eliminated',seat:t.seat});}
    }
  }
  respawn(t) {
    const [x,y]=this.spawns[t.seat];
    Object.assign(t,{x,y,cell:[Math.floor(x),Math.floor(y)],hull:(t.seat+1)%4,turret:(t.seat*2+3)%8,
      alive:true,hp:3,ammo:4,fireCd:0,reload:0,queue:[],move:null,effects:{spawn_guard:20},shieldHp:0,pierce:false});
    this.feedback(t,'respawn',x,y);this.emit({type:'respawn',seat:t.seat,x,y});
  }
  supplies() {
    if (this.tick%50===0 && !this.pickups.some(p=>p.kind==='star')) {
      const [x,y]=this.starSites[Math.floor(this.rng()*this.starSites.length)];
      if (this.passable(Math.floor(x),Math.floor(y))) this.pickups.push({kind:'star',x,y});
    }
    if (this.supplySchedule) {
      for (const p of this.supplySchedule[this.tick] || [])
        if (this.passable(Math.floor(p.x),Math.floor(p.y)) && !this.pickups.some(q=>q.kind===p.kind && sq(p,q)<.01))
          this.pickups.push({...p});
    }
  }
  pickupsAtTanks() {
    this.pickups=this.pickups.filter(p=>{
      const t=this.tanks.find(t=>t.alive && sq(t,p)<.26);
      if (!t) return true;
      if (p.kind==='star') t.stars++;
      else if (p.kind==='repair') t.hp=Math.min(3,t.hp+1);
      else {t.ammo=4;t.reload=0;}
      this.feedback(t,'pickup',p.kind,0);this.emit({type:'pickup',seat:t.seat,kind:p.kind,x:p.x,y:p.y});
      return false;
    });
  }
  step() {
    this.tick++;
    for (const t of this.tanks) if (!t.alive && t.lives && this.tick>=t.respawnAt) this.respawn(t);
    // All policy inputs describe the same pre-movement state. A preceding
    // seat's newly chosen heading must not leak into another seat's input.
    const observations=this.tanks.map(t=>t.alive && !t.disabled && !t.queue.length && this.tick-t.lastCall>=2 ? this.observation(t) : null);
    for(const t of this.tanks)if(observations[t.seat])this.decide(t,observations[t.seat]);
    const guns=this.tanks.map(t=>t.alive && !t.disabled ? this.commands(t) : null);
    for (const t of this.tanks) if (t.alive) this.move(t);
    for (const t of this.tanks) if (t.alive) this.gun(t,guns[t.seat]);
    this.supplies();this.pickupsAtTanks();
    const hits=this.tanks.map(()=>[]);this.projectiles(hits);this.settle(hits);
    for (const t of this.tanks) {
      if (t.fireCd) t.fireCd--;if (t.skillCd) t.skillCd--;if (t.bombCd) t.bombCd--;
      if (t.alive && t.reload && --t.reload===0) {t.ammo=Math.min(4,t.ammo+1);if(t.ammo<4)t.reload=12;}
      for (const name of Object.keys(t.effects)) if (--t.effects[name]===0) {
        delete t.effects[name];if(name==='shield')t.shieldHp=0;if(name==='pierce')t.pierce=false;
      }
    }
  }
  score(t) { return 3*t.kills+2*t.stars+2*t.lives; }
  run() {
    while (this.tick<this.maxTicks && this.tanks.filter(t=>t.lives>0).length>1) this.step();
    const ordered=[...this.tanks].sort((a,b)=>this.score(b)-this.score(a) || b.lives-a.lives || b.hp-a.hp ||
      b.damageDealt-a.damageDealt || (b.eliminatedAt??Infinity)-(a.eliminatedAt??Infinity));
    return {ticks:this.tick,tanks:this.tanks.map(t=>({seat:t.seat,rank:ordered.indexOf(t)+1,score:this.score(t),
      stars:t.stars,kills:t.kills,lives:t.lives,hp:t.hp,survival:t.eliminatedAt??this.tick,
      calls:t.calls,faults:t.faults,cpuMs:Math.round(t.cpuMs),
      rejections:this.events.filter(r=>r.event.type==='rejected' && r.event.seat===t.seat).length}))};
  }
}

function fromReplay(file) {
  const replay=JSON.parse(fs.readFileSync(file,'utf8'));
  if (!replay.complete || replay.descriptor.rules_version!=='rsi-tank-3.1') throw new Error('Unexpected replay rules');
  const info=replay.streams.public_static[0].replay;
  const frames=new Map(replay.streams.public_frames.map(f=>[f.source_tick,f.state]));
  const supplySchedule={};let previous=new Set();
  for (const [tick,frame] of frames) {
    const current=new Set(frame.pickups.map(p=>p.kind+','+p.x+','+p.y));
    for (const p of frame.pickups) if (p.kind!=='star' && !previous.has(p.kind+','+p.x+','+p.y))
      (supplySchedule[tick] ||= []).push({kind:p.kind,x:p.x,y:p.y});
    previous=current;
  }
  return {map:info.map.tiles,spawns:info.map.spawns,starSites:info.map.star_sites,supplySchedule};
}
module.exports={Arena,fromReplay,random,policy,D4,D8};
