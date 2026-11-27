/* METHOD
 * 方法类别: 规则与状态机
 * 核心思路: 争夺星核和补给前，比较短距离移动中的炮弹、爆炸和受瞄准风险。
 * 数据与训练: 只使用比赛提供的观察；没有训练参数。
 * 本版改动: 用物理位置、车身转向和剩余移动预测风险；已经走向补给时不掉头；开火严格等待冷却。
END */
// Based on the official Controller example for AGX tank rsi-tank-3.1.
// https://agx.cool/#/docs/tank
const LOADOUT = 'shield';
const DIRS4 = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const DIRS8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const LOOK_TICKS = 6;
const SAMPLES = LOOK_TICKS * 2;
const key = (x, y) => x + ',' + y;
function solid(game, x, y) { const t = game.tile(x, y); return t === 's' || t === 'b' || t === 'm'; }
// Direction 0..7 of a clear straight shot from cell a to cell b, or -1.
function shotDir(game, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if ((!dx && !dy) || (dx && dy && Math.abs(dx) !== Math.abs(dy))) return -1;
  const sx = Math.sign(dx), sy = Math.sign(dy), n = Math.max(Math.abs(dx), Math.abs(dy));
  for (let i = 1; i <= n; i++) {
    const x = a[0] + sx * i, y = a[1] + sy * i;
    if (i < n && solid(game, x, y)) return -1;
    if (sx && sy && solid(game, x - sx, y) && solid(game, x, y - sy)) return -1;
  }
  return DIRS8.findIndex(d => d[0] === sx && d[1] === sy);
}
// Match the start too: an in-progress move may already be taking us to a goal.
function route(game, start, isGoal, avoid, maxSteps = Infinity) {
  const q = [[start[0], start[1], null, 0]], seen = new Set([key(...start)]);
  for (let h = 0; h < q.length; h++) {
    const [x, y, first, d] = q[h];
    if (isGoal(x, y)) return {dir: first};
    if (d >= maxSteps) continue;
    for (let k = 0; k < 4; k++) {
      const nx = x + DIRS4[k][0], ny = y + DIRS4[k][1], id = key(nx, ny);
      if (seen.has(id) || !game.passable(nx, ny) || avoid.has(id)) continue;
      seen.add(id); q.push([nx, ny, first === null ? k : first, d + 1]);
    }
  }
  return null;
}
function turns(from, to) {
  const n = Math.abs(from - to);
  return Math.min(n, 4 - n);
}
function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

function attackOption(me, game, rivals) {
  if (me.ammo < 1 || me.fireCd !== 0) return null;
  let best = null;
  for (const r of rivals) {
    const range = dist(me.cell, r.cell);
    if (range > 7) continue;
    const d = shotDir(game, me.cell, r.cell);
    if (d >= 0 && (!best || range < best.range)) best = {dir: d, range};
  }
  return best;
}

function blastZones(game) {
  const union = new Set(), bombs = [];
  for (const b of game.bombs) {
    const bx = Math.floor(b.x), by = Math.floor(b.y);
    const cells = new Set([key(bx, by)]);
    for (const [dx, dy] of DIRS4) for (let k = 1; k <= 2; k++) {
      const x = bx + dx * k, y = by + dy * k;
      if (solid(game, x, y)) break;
      cells.add(key(x, y));
    }
    for (const c of cells) union.add(c);
    bombs.push({cells, fuse: b.fuse});
  }
  return {union, bombs};
}

// Half-tick samples preserve the existing move before the next turn/go can start.
function motion(me, dir) {
  const cx = me.cell[0] + 0.5, cy = me.cell[1] + 0.5;
  const left = me.moving ? Math.round(3 * Math.hypot(cx - me.x, cy - me.y)) : 0;
  const start = left + (dir === null ? 0 : turns(me.hull, dir));
  const [dx, dy] = dir === null ? [0, 0] : DIRS4[dir];
  const points = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const tick = i / 2;
    if (tick < left) {
      points.push([me.x + (cx - me.x) * tick / left, me.y + (cy - me.y) * tick / left]);
    } else {
      const f = Math.min(1, Math.max(0, (tick - start) / 3));
      points.push([cx + dx * f, cy + dy * f]);
    }
  }
  return points;
}

// The straight segment ends at an obstacle; later ricochets can be reevaluated when visible.
function clearRay(game, x, y, dx, dy, samples) {
  for (let i = 1; i <= samples; i++) {
    const px = Math.floor(x + dx * (i - 1) / 2), py = Math.floor(y + dy * (i - 1) / 2);
    const nx = Math.floor(x + dx * i / 2), ny = Math.floor(y + dy * i / 2);
    if (solid(game, nx, ny) || (px !== nx && py !== ny && solid(game, nx, py) && solid(game, px, ny))) return (i - 1) / 2;
  }
  return samples / 2;
}

function shellRays(me, game) {
  const rays = [];
  for (const s of game.shells) {
    if (s.owner === me.seat) continue;
    const [dx, dy] = DIRS8[s.dir];
    rays.push({x: s.x, y: s.y, dx, dy, samples: clearRay(game, s.x, s.y, dx, dy, SAMPLES) * 2});
  }
  return rays;
}

function aimRays(game, rivals) {
  const rays = [];
  for (const r of rivals) {
    const [dx, dy] = DIRS8[r.turret];
    const origins = r.moving ? [[r.x, r.y, 0], [r.cell[0] + 0.5, r.cell[1] + 0.5, 2]] : [[r.x, r.y, 0]];
    for (const [x, y, delay] of origins) {
      const reach = clearRay(game, x, y, dx, dy, 14);
      if (reach > 0) rays.push({x, y, dx, dy, delay, reach, norm: dx * dx + dy * dy});
    }
  }
  return rays;
}

function aimExposure(x, y, t, rays) {
  let aim = 0;
  for (const r of rays) {
    if (t < r.delay) continue;
    const ux = x - r.x, uy = y - r.y;
    const along = (ux * r.dx + uy * r.dy) / r.norm;
    const cross = ux * r.dy - uy * r.dx;
    if (along < 0.2 || along > r.reach + 0.15 || cross * cross > 0.31 * r.norm) continue;
    const distance = along * Math.sqrt(r.norm);
    aim = Math.max(aim, distance <= 2.5 ? 1.6 : distance <= 4.5 ? 1.1 : 0.65);
  }
  return aim;
}

function risk(me, dir, shells, rays, blasts) {
  const points = motion(me, dir), hits = [];
  for (const s of shells) {
    for (let i = 0; i <= s.samples; i++) {
      const [x, y] = points[i];
      const dx = x - (s.x + s.dx * i / 2), dy = y - (s.y + s.dy * i / 2);
      if (dx * dx + dy * dy <= 0.31) { hits.push([i / 2, 1]); break; }
    }
  }
  for (const b of blasts.bombs) {
    if (b.fuse < 1 || b.fuse > LOOK_TICKS) continue;
    // The fuse is observed before the current tick's update.
    const t = b.fuse - 1;
    const [x, y] = points[t * 2];
    if (b.cells.has(key(Math.floor(x), Math.floor(y)))) hits.push([t, 2]);
  }
  const fx = me.effects || {}, guard = fx.spawn_guard || 0, shield = fx.shield || 0;
  let hpLoss = 0, shieldHp = me.shieldHp || 0, shieldLoss = 0, firstHit = Infinity;
  hits.sort((a, b) => a[0] - b[0]);
  for (const [t, power] of hits) {
    if (t < guard) continue;
    const absorbed = t < shield ? Math.min(shieldHp, power) : 0;
    shieldHp -= absorbed; shieldLoss += absorbed;
    hpLoss += power - absorbed;
    if (power > absorbed) firstHit = Math.min(firstHit, t);
  }
  let exposure = 0;
  for (let t = 1; t <= LOOK_TICKS; t++) {
    if (t < guard) continue;
    const [x, y] = points[t * 2];
    exposure += aimExposure(x, y, t, rays) * (t < shield && shieldHp > 0 ? 0.5 : 1);
  }
  exposure /= LOOK_TICKS;
  const healthWeight = me.hp <= 1 ? 2.4 : me.hp === 2 ? 1.45 : 0.85;
  return {
    cost: hpLoss * 5 + shieldLoss * 0.25 + (hpLoss >= me.hp ? 5 : 0) + exposure * healthWeight,
    hpLoss, firstHit, exposure,
  };
}

function pickupRoute(me, game, avoid, kind, maxSteps) {
  const goals = new Set();
  for (const p of game.pickups) if (p.kind === kind) goals.add(key(Math.floor(p.x), Math.floor(p.y)));
  return goals.size ? route(game, me.cell, (x, y) => goals.has(key(x, y)), avoid, maxSteps) : null;
}

function strategicPlan(me, game, nearest, shots, occupied, blast) {
  if (blast.has(key(...me.cell))) {
    const escape = route(game, me.cell, (x, y) => !blast.has(key(x, y)), occupied);
    if (escape) return {dir: escape.dir, escaping: true};
  }
  const avoid = new Set([...occupied, ...blast]);
  let path;
  if (me.hp <= 2 && (path = pickupRoute(me, game, avoid, 'repair', 4))) return path;
  if (shots) return {dir: null, shoot: true};
  if (me.ammo === 0 && (path = pickupRoute(me, game, avoid, 'ammo', 4))) return path;
  if ((path = pickupRoute(me, game, avoid, 'star'))) return path;
  if (me.hp <= 2 && (path = pickupRoute(me, game, avoid, 'repair'))) return path;
  if (me.ammo <= 2 && (path = pickupRoute(me, game, avoid, 'ammo'))) return path;
  const center = game.center.map(Math.floor);
  if (nearest && nearest.range <= 6) {
    // A clear firing tile remains useful while the gun reloads.
    if (shotDir(game, me.cell, nearest.r.cell) >= 0) return {dir: null};
    path = route(game, me.cell, (x, y) => dist([x, y], center) <= 4 && shotDir(game, [x, y], nearest.r.cell) >= 0, avoid);
    if (path) return path;
  }
  return route(game, me.cell, (x, y) => dist([x, y], center) <= 2.5, avoid) || {dir: null};
}

function onIdle(me, rivals, game) {
  const occupied = new Set();
  let nearest = null;
  for (const r of rivals) {
    occupied.add(key(...r.cell));
    const range = Math.hypot(r.x - me.x, r.y - me.y);
    if (!nearest || range < nearest.range) nearest = {r, range};
  }
  const shot = attackOption(me, game, rivals), blasts = blastZones(game);
  const intent = strategicPlan(me, game, nearest, shot, occupied, blasts.union);
  let dir = intent.dir;
  let shielding = false;
  if (rivals.length || game.shells.length || blasts.bombs.length) {
    const shells = shellRays(me, game), rays = aimRays(game, rivals);
    let best = risk(me, dir, shells, rays, blasts);
    let bestCost = best.cost;
    if (bestCost > 0.4) {
      for (const next of [null, 0, 1, 2, 3]) {
        if (next === intent.dir) continue;
        let penalty = 0.5;
        if (next !== null) {
          const [dx, dy] = DIRS4[next], x = me.cell[0] + dx, y = me.cell[1] + dy;
          if (!game.passable(x, y) || occupied.has(key(x, y))) continue;
          if (blasts.union.has(key(x, y))) {
            if (!intent.escaping) continue;
            penalty += 1;
          }
          penalty += 0.12 * turns(me.hull, next);
        } else if (intent.escaping) penalty += 1.5;
        const danger = risk(me, next, shells, rays, blasts);
        if (danger.cost + penalty < bestCost) {
          dir = next; best = danger; bestCost = danger.cost + penalty;
        }
      }
    }
    if (me.skillCd === 0 && !me.shieldHp &&
        ((best.hpLoss > 0 && best.firstHit <= 4) ||
         (me.hp <= 2 && nearest && nearest.range <= 3 && best.exposure > 0.85))) {
      me.useSkill();
      shielding = true;
    }
  }
  if (dir !== null) {
    // One ready turret command can run on the same tick as a body command.
    if (!shielding && shot && shot.dir === me.turret && !intent.escaping) me.fire();
    me.face(dir); me.go(); return;
  }
  if (shot && (intent.shoot || (intent.dir !== null && !intent.escaping))) {
    if (me.turret !== shot.dir) me.aim(shot.dir);
    me.fire();
    return;
  }
  const look = nearest ? game.dirTo(me.x, me.y, nearest.r.x, nearest.r.y) : me.turret;
  if (look !== null && me.turret !== look) me.aim(look);
  else me.wait();
}

// ==== Official tank driving kit (copy at the start or end of a strategy) ====
// The platform calls the standard act(o) entry and receives {commands, speech, loadout?}.
// This adapter exposes onIdle(me, rivals, game) and calls it when the queue is empty.
// me.go()/turn()/aim()/fire()... queue commands for this response; the kit caches the map between terrain updates.
// Remove this block if you prefer to handle the raw observation and write act(o) yourself.
const TankKit = (() => {
  const HEADINGS = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
  const QUEUE = 16;
  let map = null;
  function dirTo(fx, fy, tx, ty) {
    const dx = tx - fx, dy = ty - fy;
    if (dx === 0 && dy === 0) return null;
    let a = Math.atan2(dx, -dy);
    if (a < 0) a += 2 * Math.PI;
    return Math.round(a / (Math.PI / 4)) % 8;
  }
  function tile(x, y) {
    return (map && y >= 0 && y < map.length && x >= 0 && x < map[y].length) ? map[y][x] : 's';
  }
  function times(n, name) {
    n = n === undefined ? 1 : n;
    if (!Number.isInteger(n) || n < 1 || n > QUEUE) throw new Error(name + '(n): n = 1..16');
    return n;
  }
  function step(o, onIdle) {
    if (typeof onIdle !== 'function') throw new Error('onIdle(me, rivals, game) required');
    if (o.map) map = o.map;
    const commands = [], speech = [];
    const push = (type, extra) => {
      if (commands.length >= QUEUE) throw new Error('queue full (16)');
      commands.push(Object.assign({type}, extra || {}));
    };
    const m = o.me;
    const me = Object.assign({}, m, {
      events: (o.events || []).map(e => ({type: e[0], a: e[1], b: e[2]})),
      go(n) { n = times(n, 'go'); for (let i = 0; i < n; i++) push('go'); },
      turn(side) {
        if (side !== 'left' && side !== 'right') throw new Error("turn('left' | 'right')");
        push('turn', {side});
      },
      face(dir) {
        if (!Number.isInteger(dir) || dir < 0 || dir > 3) throw new Error('face(0..3)');
        let h = m.hull;
        while (h !== dir) {
          if ((dir - h + 4) % 4 === 3) { push('turn', {side: 'left'}); h = (h + 3) % 4; }
          else { push('turn', {side: 'right'}); h = (h + 1) % 4; }
        }
      },
      aim(dir) {
        if (!Number.isInteger(dir) || dir < 0 || dir > 7) throw new Error('aim(0..7)');
        push('aim', {dir});
      },
      aimAt(x, y) { const d = dirTo(m.x, m.y, x, y); if (d !== null) push('aim', {dir: d}); return d; },
      fire() { push('fire'); },
      useSkill() { push('skill'); },
      bomb() { push('bomb'); },
      wait(n) { n = times(n, 'wait'); for (let i = 0; i < n; i++) push('wait'); },
      speak(text) { if (!speech.length) speech.push(String(text).trim().slice(0, 40)); },
    });
    const rivals = (o.rivals || []).map(r => Object.assign({}, r));
    const game = {
      tick: o.tick, size: o.size, center: o.center, map, tile, dirTo, headings: HEADINGS,
      passable(x, y) { const t = tile(x, y); return t === '.' || t === 'g'; },
      pickups: (o.pickups || []).map(p => ({kind: p[0], x: p[1], y: p[2]})),
      shells: (o.shells || []).map(s => ({x: s[0], y: s[1], dir: s[2], owner: s[3]})),
      bombs: (o.bombs || []).map(b => ({x: b[0], y: b[1], fuse: b[2], owner: b[3]})),
      scoreboard: (o.board || []).map(b => ({seat: b[0], score: b[1], lives: b[2], alive: !!b[3]})),
    };
    onIdle(me, rivals, game);
    const out = {commands, speech};
    if (o.first) out.loadout = typeof LOADOUT === 'string' ? LOADOUT.slice(0, 16) : 'shield';
    return out;
  }
  return {step, dirTo, tile};
})();
function act(o) { return TankKit.step(o, typeof onIdle === 'function' ? onIdle : null); }
// ==== End of official tank driving kit ====
