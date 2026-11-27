/* METHOD
 * 方法类别: 规则与状态机
 * 核心思路: 争夺星核和补给前，比较短距离移动中的炮弹、爆炸和受瞄准风险。
 * 数据与训练: 只使用比赛提供的观察；没有训练参数。
 * 本版改动:依据自己的受击事件与已承诺移动，清理反弹记忆中已经命中的炮弹。
END */
// Based on the official Controller example for AGX tank rsi-tank-3.1.
// https://agx.cool/#/docs/tank
const LOADOUT = 'shield';
const DIRS4 = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const DIRS8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const LOOK_TICKS = 6;
const SAMPLES = LOOK_TICKS * 2;
const SHOT_CONTACT_RADIUS2 = 0.26;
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
    if (isGoal(x, y)) return {dir: first, steps: d};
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

function committedMove(tank, rival = false) {
  let cx = tank.cell[0] + 0.5, cy = tank.cell[1] + 0.5;
  if (rival && tank.moving) {
    // A rival's reported cell can change halfway through a step. Use the next
    // cell center along its actual heading, not the cell it is occupying now.
    const [dx, dy] = DIRS4[tank.hull];
    if (dx) cx = (dx > 0 ? Math.ceil(tank.x - 0.5) : Math.floor(tank.x - 0.5)) + 0.5;
    if (dy) cy = (dy > 0 ? Math.ceil(tank.y - 0.5) : Math.floor(tank.y - 0.5)) + 0.5;
  }
  const remaining = tank.moving ? Math.max(1, Math.round(
    (tank.effects?.boost ? 2 : 3) * Math.hypot(cx - tank.x, cy - tank.y))) : 0;
  return {cx, cy, remaining};
}

function targetAt(tank, move, tick) {
  if (!move.remaining) return [tank.x, tank.y];
  const f = Math.min(tick / move.remaining, 1);
  return [tank.x + (move.cx - tank.x) * f, tank.y + (move.cy - tank.y) * f];
}

// Fire uses the last completed cell, even when the tank is between two centers.
function muzzleAt(me, move, delay) {
  if (move.remaining <= delay + 1) return [move.cx, move.cy];
  const [dx, dy] = DIRS4[me.hull];
  return [move.cx - dx, move.cy - dy];
}

function attackOptions(me, game, rivals, prefix = 0) {
  let best = null, aimed = null;
  if (me.ammo < 1 || me.fireCd !== 0 || !rivals.length) return {best, aimed};
  const own = committedMove(me);
  const targets = rivals.filter(r => Math.hypot(r.x - me.x, r.y - me.y) <= 7.5).map(r => {
    const move = committedMove(r, true);
    return {
      pos: Array.from({length: 10}, (_, t) => targetAt(r, move, t)),
      guard: r.effects?.spawn_guard || 0,
      finisher: r.hp === 1 && !r.effects?.shield ? 0.7 : 0,
    };
  });
  if (!targets.length) return {best, aimed};
  for (let dir = 0; dir < DIRS8.length; dir++) {
    const [dx, dy] = DIRS8[dir], delay = prefix + Number(dir !== me.turret);
    const [x0, y0] = muzzleAt(me, own, delay);
    // Diagonal shells cover sqrt(2) tiles per tick; keep the same distance limit.
    const reach = 2 * clearRay(game, x0, y0, dx, dy, dx !== 0 && dy !== 0 ? 10 : 14);
    for (let i = 1; i <= reach; i++) {
      const t = delay + Math.ceil(i / 2);
      const x = x0 + dx * i / 2, y = y0 + dy * i / 2;
      let score = -Infinity;
      for (const target of targets) {
        const [rx, ry] = target.pos[t];
        const error = (x - rx) ** 2 + (y - ry) ** 2;
        if (error > SHOT_CONTACT_RADIUS2 || t <= target.guard) continue;
        score = Math.max(score, target.finisher - 0.46 * t - 1.1 * error);
      }
      if (score === -Infinity) continue;
      const shot = {dir, score};
      if (!best || score > best.score) best = shot;
      if (dir === me.turret) aimed = shot;
      break; // Only the first contact on this ray is reachable.
    }
  }
  return {best, aimed};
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
    // At a grid line, use the cell just ahead along the ray. Plain floor
    // chooses the wrong side of north/west boundaries and diagonal corners.
    const px = Math.floor(x + dx * ((i - 1) / 2 + 1e-7)), py = Math.floor(y + dy * ((i - 1) / 2 + 1e-7));
    const nx = Math.floor(x + dx * (i / 2 + 1e-7)), ny = Math.floor(y + dy * (i / 2 + 1e-7));
    if (solid(game, nx, ny) || (px !== nx && py !== ny && solid(game, nx, py) && solid(game, px, ny))) return (i - 1) / 2;
  }
  return samples / 2;
}

function shellRays(me, game) {
  const rays = [];
  for (const s of game.shells) {
    const [dx, dy] = DIRS8[s.dir];
    // Our own shell can hit us after ricocheting. Keep it in the damage risk,
    // but retain ownership because only different owners' shells can clash.
    rays.push({x: s.x, y: s.y, dx, dy, owner: s.owner,
      samples: clearRay(game, s.x, s.y, dx, dy, SAMPLES) * 2});
  }
  return rays;
}

// A missing shell may have hit something unseen. Keep its path as a possible
// hazard only; public replay IDs, projectile kind and prior bounce count are
// not observations and must never enter this tracker.
let shellMemoryTick = null, shellMemoryTerrain = null, shellMemoryTracks = [], shellMemoryOwn = null;
const shellKey = s => [s.x, s.y, s.dir, s.owner].join(',');

function advanceMemoryShell(game, s) {
  let [dx, dy] = DIRS8[s.dir];
  const x = s.x + dx / 2, y = s.y + dy / 2;
  const px = Math.floor(s.x + dx * 1e-7), py = Math.floor(s.y + dy * 1e-7);
  const nx = Math.floor(x + dx * 1e-7), ny = Math.floor(y + dy * 1e-7);
  const sx = solid(game, nx, py), sy = solid(game, px, ny);
  const corner = px !== nx && py !== ny && sx && sy;
  if (solid(game, nx, ny) || corner) {
    // At a blocked diagonal corner, either steel flank reflects both axes.
    const steel = game.tile(nx, ny) === 's' ||
      (corner && !solid(game, nx, ny) &&
       (game.tile(nx, py) === 's' || game.tile(px, ny) === 's'));
    if (!steel || !dx || !dy || s.bounces >= 2) return false;
    if (sx && !sy) dx = -dx;
    else if (sy && !sx) dy = -dy;
    else { dx = -dx; dy = -dy; }
    s.dir = DIRS8.findIndex(d => d[0] === dx && d[1] === dy);
    s.bounces++;
  }
  s.x = x; s.y = y;
  return true;
}

function memoryPositionVisible(me, game, s) {
  if (s.owner === me.seat) return true;
  // Visibility follows the occupied grid cell, including mid-move cell changes.
  const ox = Math.floor(me.x) + 0.5, oy = Math.floor(me.y) + 0.5;
  if (Math.hypot(s.x - ox, s.y - oy) > 7.5) return false;
  const times = new Set([0, 1]);
  for (const [a, b] of [[ox, s.x], [oy, s.y]]) {
    if (a === b) continue;
    for (let edge = Math.ceil(Math.min(a, b)); edge <= Math.floor(Math.max(a, b)); edge++) {
      const t = (edge - a) / (b - a);
      if (t >= 0 && t <= 1) times.add(t);
    }
  }
  const ordered = [...times].sort((a, b) => a - b);
  for (let i = 1; i < ordered.length; i++) times.add((ordered[i - 1] + ordered[i]) / 2);
  for (const t of times) {
    const x = ox + (s.x - ox) * t, y = oy + (s.y - oy) * t;
    // Check both sides of touched grid lines, including a single corner wall.
    for (const xx of [Math.floor(x - 1e-7), Math.floor(x + 1e-7)])
      for (const yy of [Math.floor(y - 1e-7), Math.floor(y + 1e-7)])
        if (solid(game, xx, yy)) return false;
  }
  return true;
}

function rememberShells(me, game) {
  if (shellMemoryTick === null || game.tick <= shellMemoryTick || shellMemoryTerrain !== game.map) {
    shellMemoryTracks = [];
    shellMemoryOwn = null;
    shellMemoryTick = game.tick;
  }
  const visible = new Set(game.shells.map(shellKey)), hidden = [], matchedBounces = new Map();
  const hitOwners = new Set((me.events || []).filter(e => e.type === 'hit_taken' && e.b === 1).map(e => e.a));
  for (const previous of shellMemoryTracks) {
    if (game.tick - previous.seen > 16) continue;
    const s = {...previous};
    let alive = true;
    // A one-point hit and an intersection during the already committed move
    // retire a previously visible shell. Later body commands are unknown here.
    const confirmedHit = shellMemoryOwn && shellMemoryOwn.deaths === me.deaths &&
      previous.seen === shellMemoryTick && hitOwners.has(previous.owner);
    for (let i = 0; i < 2 * (game.tick - shellMemoryTick); i++) {
      if (!advanceMemoryShell(game, s)) { alive = false; break; }
      const tick = Math.floor(i / 2) + 1;
      if (confirmedHit && tick <= shellMemoryOwn.move.remaining) {
        const [x, y] = targetAt(shellMemoryOwn, shellMemoryOwn.move, tick);
        if ((x - s.x) ** 2 + (y - s.y) ** 2 < 0.25) { alive = false; break; }
      }
    }
    if (!alive) continue;
    const id = shellKey(s);
    if (visible.has(id)) {
      // Reacquisition must not grant two more ricochets. These are only the
      // bounces inferred since first sight; ambiguous matches use the minimum.
      matchedBounces.set(id, Math.min(matchedBounces.get(id) ?? Infinity, s.bounces));
      continue;
    }
    if (memoryPositionVisible(me, game, s)) continue;
    hidden.push(s);
  }
  shellMemoryTracks = hidden.concat(game.shells.filter(s => s.owner !== me.seat)
    .map(s => ({...s, bounces: matchedBounces.get(shellKey(s)) ?? 0, seen: game.tick}))).slice(-64);
  shellMemoryTick = game.tick;
  shellMemoryTerrain = game.map;
  shellMemoryOwn = {x: me.x, y: me.y, deaths: me.deaths, move: committedMove(me)};
  return hidden.map(s => {
    const future = {...s}, points = [[s.x, s.y]];
    for (let i = 1; i <= SAMPLES; i++) {
      if (!advanceMemoryShell(game, future)) break;
      points.push([future.x, future.y]);
    }
    return points;
  });
}

function interceptShot(me, game, shells, dir) {
  if (!shells.length || me.ammo < 1 || me.fireCd !== 0) return null;
  const points = motion(me, dir);
  const guard = me.effects?.spawn_guard || 0;
  const threats = [];
  for (const s of shells) {
    if (s.owner === me.seat) continue;
    for (let i = 0; i <= s.samples; i++) {
      const [x, y] = points[i];
      const ux = x - s.x - s.dx * i / 2, uy = y - s.y - s.dy * i / 2;
      if (ux * ux + uy * uy > 0.31) continue;
      if (i / 2 >= guard && i > 1) threats.push({shell: s, impact: i});
      break;
    }
  }
  if (!threats.length) return null;
  const own = committedMove(me);
  let best = null;
  // With a body command, only an already-aimed shot can fit the same tick.
  const headings = dir === null ? [0, 1, 2, 3, 4, 5, 6, 7] : [me.turret];
  for (const shotDir of headings) {
    const delay = Number(shotDir !== me.turret), [dx, dy] = DIRS8[shotDir];
    const [x0, y0] = muzzleAt(me, own, delay);
    const reach = 2 * clearRay(game, x0, y0, dx, dy, SAMPLES - 2 * delay);
    for (let i = 1; i <= reach; i++) {
      const elapsed = 2 * delay + i;
      if (best && elapsed >= best.elapsed) break;
      const x = x0 + dx * i / 2, y = y0 + dy * i / 2;
      // A half-tile separation is a near miss in recorded referee events.
      // Standard shells occupy half-grid points, so this requires overlap.
      if (threats.some(({shell: s, impact}) => elapsed < impact &&
          (x - s.x - s.dx * elapsed / 2) ** 2 + (y - s.y - s.dy * elapsed / 2) ** 2 < 0.25)) {
        best = {dir: shotDir, elapsed};
        break;
      }
    }
  }
  return best;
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

// At one HP, consider a new shot from a visible enemy, not just its current aim.
// These lanes are a preference, not damage: we don't observe enemy cooldowns.
function reactionRays(game, rivals, extraStep = true) {
  const rays = [];
  for (const r of rivals) {
    const move = committedMove(r, true);
    function add(x, y, ready, confidence, lastLaunch = LOOK_TICKS) {
      for (let d = 0; d < 8; d++) {
        const fireAt = Math.max(ready, d === r.turret ? 1 : 2);
        if (fireAt > lastLaunch) continue;
        const [dx, dy] = DIRS8[d], norm = dx * dx + dy * dy;
        const reach = clearRay(game, x, y, dx, dy, 2 * (LOOK_TICKS - fireAt + 1));
        if (reach > 0) rays.push({x, y, dx, dy, norm, reach, fireAt, lastLaunch, confidence});
      }
    }
    if (move.remaining > 1) {
      const [x, y] = muzzleAt(r, move, 0);
      add(x, y, 1, 1, move.remaining - 1);
    }
    add(move.cx, move.cy, Math.max(1, move.remaining), 1);
    if (!extraStep) continue;
    // One hypothetical extra step can open a lane at the end of our own move.
    for (let h = 0; h < 4; h++) {
      const [dx, dy] = DIRS4[h], x = move.cx + dx, y = move.cy + dy;
      const start = move.remaining + turns(r.hull, h);
      const ticks = r.effects?.boost > start + 1 ? 2 : 3;
      const ready = start + ticks;
      if (ready < LOOK_TICKS && game.passable(Math.floor(x), Math.floor(y))) add(x, y, ready, 0.55);
    }
  }
  return rays;
}

function reactionExposure(x, y, tick, rays) {
  let best = 0;
  for (const r of rays) {
    if (tick < r.fireAt) continue;
    const ux = x - r.x, uy = y - r.y;
    const along = (ux * r.dx + uy * r.dy) / r.norm;
    const cross = ux * r.dy - uy * r.dx;
    // The tank's edge can overlap the last clear shell position even when
    // its center projects just beyond the ray. Check the finite segment.
    const pastEnd = Math.max(0, along - r.reach);
    if (along < 0.2 || cross * cross / r.norm + pastEnd * pastEnd * r.norm > SHOT_CONTACT_RADIUS2) continue;
    const contactAlong = Math.min(along, r.reach);
    const flight = Math.max(1, Math.ceil(contactAlong - 0.35));
    if (r.fireAt + flight - 1 > tick || r.lastLaunch + Math.ceil(contactAlong + 0.35) - 1 < tick) continue;
    const distance = along * Math.sqrt(r.norm);
    best = Math.max(best, r.confidence * (distance <= 2.5 ? 1.25 : distance <= 4.5 ? 0.9 : 0.65));
  }
  return best;
}

function imminentReaction(me, game, rivals, dir) {
  const points = motion(me, dir), guard = me.effects?.spawn_guard || 0;
  // A shield can cover a shot before the next callback. Use only the enemy's
  // current move and a possible turret turn, without guessing another step.
  const rays = reactionRays(game, rivals, false);
  for (let t = 1; t <= 2; t++) {
    if (t < guard) continue;
    const [x, y] = points[t * 2];
    if (reactionExposure(x, y, t, rays) > 0) return true;
  }
  return false;
}

function risk(me, dir, shells, rays, blasts, response = [], memories = []) {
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
  let exposure = 0, responseRisk = 0;
  for (let t = 1; t <= LOOK_TICKS; t++) {
    if (t < guard) continue;
    const [x, y] = points[t * 2];
    exposure += aimExposure(x, y, t, rays) * (t < shield && shieldHp > 0 ? 0.5 : 1);
    if (response.length) {
      const possible = reactionExposure(x, y, t, response);
      responseRisk += 2.7 * possible / LOOK_TICKS + (t === LOOK_TICKS ? 0.35 * possible : 0);
    }
  }
  exposure /= LOOK_TICKS;
  // A remembered collision is uncertain: use half a known hit's cost, never
  // hpLoss, a lethal bonus, a shield trigger or an interception target.
  let memoryRisk = 0;
  for (const path of memories) {
    for (let i = 1; i < path.length; i++) {
      const t = i / 2;
      if (t < guard || (t < shield && shieldHp > 0)) continue;
      const [x, y] = points[i], [sx, sy] = path[i];
      if ((x - sx) ** 2 + (y - sy) ** 2 <= 0.31) { memoryRisk = 2.5; break; }
    }
    if (memoryRisk) break;
  }
  const healthWeight = me.hp <= 1 ? 2.4 : me.hp === 2 ? 1.45 : 0.85;
  return {
    cost: hpLoss * 5 + shieldLoss * 0.25 + (hpLoss >= me.hp ? 5 : 0) + exposure * healthWeight + responseRisk + memoryRisk,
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
  if ((path = pickupRoute(me, game, avoid, 'star'))) {
    if (me.hp === 1) {
      const repair = pickupRoute(me, game, avoid, 'repair', path.steps - 1);
      if (repair) return repair;
    }
    return path;
  }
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
  const memories = rememberShells(me, game);
  const occupied = new Set();
  let nearest = null;
  for (const r of rivals) {
    occupied.add(key(...r.cell));
    const range = Math.hypot(r.x - me.x, r.y - me.y);
    if (!nearest || range < nearest.range) nearest = {r, range};
  }
  const attacks = attackOptions(me, game, rivals), blasts = blastZones(game);
  const intent = strategicPlan(me, game, nearest, attacks.best, occupied, blasts.union);
  let dir = intent.dir;
  let shielding = false;
  let intercept = null;
  if (rivals.length || game.shells.length || blasts.bombs.length || memories.length) {
    const shells = shellRays(me, game), rays = aimRays(game, rivals);
    const response = me.hp === 1 && !me.shieldHp && me.skillCd > 0 ? reactionRays(game, rivals) : [];
    let best = risk(me, dir, shells, rays, blasts, response, memories);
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
        const danger = risk(me, next, shells, rays, blasts, response, memories);
        if (danger.cost + penalty < bestCost) {
          dir = next; best = danger; bestCost = danger.cost + penalty;
        }
      }
    }
    if (me.skillCd === 0 && !me.shieldHp &&
        ((best.hpLoss > 0 && best.firstHit <= 4) ||
         (me.hp <= 2 && nearest && nearest.range <= 3 && best.exposure > 0.85) ||
         (me.hp === 1 && imminentReaction(me, game, rivals, dir)))) {
      me.useSkill();
      shielding = true;
    }
    if (!shielding && best.hpLoss > 0) intercept = interceptShot(me, game, shells, dir);
  }
  if (dir !== null) {
    // One ready turret command can run on the same tick as a body command.
    if (intercept) me.fire();
    else if (!intent.escaping) {
      if (!shielding && attacks.aimed) me.fire();
      // The body cannot start a new command this tick anyway. The ready gun
      // can fire right after shield without postponing the next body command.
      else if (shielding && committedMove(me).remaining > 1 &&
          attackOptions(me, game, rivals, 1).aimed) me.fire();
    }
    me.face(dir); me.go(); return;
  }
  if (intercept || intent.shoot || (!intent.escaping && (intent.dir !== null || shielding))) {
    const shot = intercept || (shielding ? attackOptions(me, game, rivals, 1).best : attacks.best);
    if (shot) {
      if (me.turret !== shot.dir) me.aim(shot.dir);
      me.fire();
      return;
    }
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
