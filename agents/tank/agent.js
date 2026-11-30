/* METHOD
 * 方法类别: 规则与状态机
 * 核心思路: 争夺星核和补给前，比较短距离移动中的炮弹、爆炸和受瞄准风险。
 * 数据与训练: 只使用比赛提供的观察；没有训练参数。
 * 本版改动: 保留近星核少转向；一血移动余一拍时先完成转向，在原前进可用拍重新观察。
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
      let score = -Infinity, finisher = false;
      for (const target of targets) {
        const [rx, ry] = target.pos[t];
        const error = (x - rx) ** 2 + (y - ry) ** 2;
        if (error > SHOT_CONTACT_RADIUS2 || t <= target.guard) continue;
        const value = target.finisher - 0.46 * t - 1.1 * error;
        if (value > score) { score = value; finisher = target.finisher > 0; }
      }
      if (score === -Infinity) continue;
      const shot = {dir, score, elapsed: t, finisher};
      if (!best || score > best.score) best = shot;
      if (dir === me.turret) aimed = shot;
      break; // Only the first contact on this ray is reachable.
    }
  }
  return {best, aimed};
}

const bombMemory = new Map();
let bombMemoryTick = -1;
function rememberBombs(game) {
  if (game.tick < bombMemoryTick) bombMemory.clear();
  bombMemoryTick = game.tick;
  for (const [id, bomb] of bombMemory) {
    if (bomb.expires < game.tick) bombMemory.delete(id);
  }
  for (const bomb of game.bombs) {
    const id = bomb.owner + ':' + key(bomb.x, bomb.y);
    bombMemory.set(id, {...bomb, expires: game.tick + bomb.fuse - 1});
  }
  // Bombs stay in place. Visibility loss does not stop their observed fuse.
  game.bombs = Array.from(bombMemory.values(), bomb => ({
    x: bomb.x, y: bomb.y, owner: bomb.owner, fuse: bomb.expires - game.tick + 1,
  }));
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
function motion(me, dir, lookTicks = LOOK_TICKS) {
  const cx = me.cell[0] + 0.5, cy = me.cell[1] + 0.5;
  const left = me.moving ? Math.round(3 * Math.hypot(cx - me.x, cy - me.y)) : 0;
  const start = left + (dir === null ? 0 : turns(me.hull, dir));
  const [dx, dy] = dir === null ? [0, 0] : DIRS4[dir];
  const points = [];
  for (let i = 0; i <= lookTicks * 2; i++) {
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

function advanceOwnRicochet(game, s, maxBounces = 1) {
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
    if (!steel || !dx || !dy || s.bounces >= maxBounces) return false;
    if (sx && !sy) dx = -dx;
    else if (sy && !sx) dy = -dy;
    else { dx = -dx; dy = -dy; }
    s.dir = DIRS8.findIndex(d => d[0] === dx && d[1] === dy);
    s.bounces++;
  }
  s.x = x; s.y = y;
  return true;
}

// Infer bounce lower bounds from legal observations and possible own launches.
// No public projectile ID, kind, lifetime or referee bounce field is read.
let ownBounceTick = null, ownBounceTerrain = null, ownBounceLife = null;
let ownBounceTracks = [], ownPossibleShots = [], ownUnknownFire = false;
let ownBounceCounts = new Map();
const ownBounceKey = s => [s.x, s.y, s.dir, s.owner].join(',');

function observeOwnBounces(me, game) {
  const matches = new Map();
  const interval = game.tick - ownBounceTick;
  const continuous = ownBounceTick !== null && interval > 0 && interval <= 16 &&
    ownBounceTerrain === game.map && ownBounceLife === me.deaths && !ownUnknownFire;
  if (continuous) {
    // A possible new shot can share an endpoint with an older shell. Include
    // every commanded launch, even if it may have been rejected or canceled.
    const seeds = ownBounceTracks.map(s => ({...s, tick: ownBounceTick})).concat(ownPossibleShots);
    for (const seed of seeds) {
      if (seed.tick >= game.tick) continue;
      const s = {...seed};
      let alive = true;
      for (let half = 0; half < 2 * (game.tick - seed.tick); half++) {
        if (!advanceOwnRicochet(game, s, 2)) { alive = false; break; }
      }
      if (!alive) continue;
      const id = ownBounceKey(s);
      matches.set(id, Math.min(matches.get(id) ?? Infinity, s.bounces));
    }
  }
  ownBounceCounts = new Map();
  ownBounceTracks = game.shells.filter(s => s.owner === me.seat).map(s => {
    const bounces = matches.get(ownBounceKey(s)) ?? 0;
    ownBounceCounts.set(ownBounceKey(s), bounces);
    return {...s, bounces};
  }).slice(-64);
  ownBounceTick = game.tick;
  ownBounceTerrain = game.map;
  ownBounceLife = me.deaths;
}

function recordPossibleOwnShots(me, game, out) {
  let gun = 0, dir = me.turret, body = false;
  ownPossibleShots = [];
  ownUnknownFire = false;
  for (const c of out.commands) {
    if (['go', 'turn', 'wait'].includes(c.type)) { body = true; continue; }
    if (c.type === 'aim') dir = c.dir;
    if (c.type === 'fire') {
      if (body) ownUnknownFire = true;
      else {
        const [x, y] = muzzleAt(me, committedMove(me), gun);
        ownPossibleShots.push({x, y, dir, owner: me.seat, bounces: 0, tick: game.tick + gun});
      }
    }
    gun++;
  }
}

function ownRicochetPath(game, shell) {
  if ((ownBounceCounts.get(ownBounceKey(shell)) ?? 0) >= 2) return [];
  const future = {...shell, bounces: 0}, points = [null];
  for (let i = 1; i <= 16; i++) {
    if (!advanceOwnRicochet(game, future)) break;
    points.push(future.bounces ? [future.x, future.y] : null);
  }
  return future.bounces ? points : [];
}

function ownShellsCanceledNow(me, rivals, rays) {
  const canceled = new Set(), near = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1]) < 0.5;
  const first = s => [s.x+s.dx/2, s.y+s.dy/2];
  for (const own of rays) {
    if (own.owner !== me.seat || !own.ricochet.length || own.samples < 1) continue;
    for (const other of rays) {
      if (other.owner === own.owner || other.samples < 1 || !near(first(own), first(other))) continue;
      const pair = [own, other];
      if (pair.some(s => [me, ...rivals].some(t => Math.hypot(first(s)[0]-t.x, first(s)[1]-t.y) <= 1.9))) continue;
      if (rays.some(s => !pair.includes(s) && s.samples >= 1 &&
          pair.some(p => s.owner !== p.owner && near(first(s), first(p))))) continue;
      canceled.add(own);
      break;
    }
  }
  return canceled;
}

function shellRays(me, game, rivals = []) {
  const rays = [];
  for (const s of game.shells) {
    const [dx, dy] = DIRS8[s.dir];
    // Our own shell can hit us after ricocheting. Keep it in the damage risk,
    // but retain ownership because only different owners' shells can clash.
    rays.push({x: s.x, y: s.y, dx, dy, owner: s.owner,
      samples: clearRay(game, s.x, s.y, dx, dy, SAMPLES) * 2,
      ownSamples: s.owner === me.seat ? clearRay(game, s.x, s.y, dx, dy, 16) * 2 : 0,
      ricochet: s.owner === me.seat && dx && dy ? ownRicochetPath(game, s) : []});
  }
  for (const s of ownShellsCanceledNow(me, rivals, rays)) s.ricochet = [];
  return rays;
}

// Only predict cancellations during a one-tick turret turn. Decline when
// another visible shell or any reachable visible tank could change the pair.
function visibleClashesDuringAim(me, rivals, shells) {
  const own = committedMove(me), removed = new Set();
  const position = (s, half) => [s.x + s.dx * half / 2, s.y + s.dy * half / 2];
  const overlap = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 < 0.25;
  for (let a = 0; a < shells.length; a++) for (let b = a + 1; b < shells.length; b++) {
    const first = shells[a], second = shells[b];
    if (first.owner === second.owner) continue;
    for (let half = 1; half <= Math.min(2, first.samples, second.samples); half++) {
      if (!overlap(position(first, half), position(second, half))) continue;
      let clear = true;
      for (let h = 1; h <= half && clear; h++) for (const s of [first, second]) {
        const p = position(s, h);
        if (overlap(p, targetAt(me, own, 1))) { clear = false; break; }
        // A visible rival could move half a tile or fire a diagonal shell this
        // tick. Include muzzle offset, flight and contact radius without
        // relying on its unknown command queue or gun cooldown.
        if (rivals.some(r => Math.hypot(p[0] - r.x, p[1] - r.y) <= 2.5)) {
          clear = false; break;
        }
        for (let k = 0; k < shells.length; k++) {
          if (k === a || k === b || shells[k].owner === s.owner || shells[k].samples < h) continue;
          if (overlap(p, position(shells[k], h))) { clear = false; break; }
        }
      }
      if (clear) { removed.add(first); removed.add(second); }
      break;
    }
  }
  return removed;
}

// During the already committed move, tank positions after each tick are fixed.
// A turn and shot can fit before the next body command, including a shot that
// intercepts a visible shell before it reaches that committed path.
function interceptCommittedMove(me, game, shells, rivals) {
  const own = committedMove(me);
  if (own.remaining < 2 || me.effects?.spawn_guard) return null;
  const threats = [];
  for (const s of shells) {
    if (s.owner === me.seat) continue;
    for (let i = 1; i <= Math.min(s.samples, own.remaining * 2); i++) {
      // Tanks finish this tick's movement before either shell half-step.
      const [x, y] = targetAt(me, own, Math.ceil(i / 2));
      const dx = x - s.x - s.dx * i / 2, dy = y - s.y - s.dy * i / 2;
      if (dx * dx + dy * dy < 0.25) {
        threats.push({shell: s, impact: i});
        break;
      }
    }
  }
  if (!threats.length) return null;
  const canceledBeforeFire = visibleClashesDuringAim(me, rivals, shells);
  let best = null;
  for (let dir = 0; dir < 8; dir++) {
    const delay = Number(dir !== me.turret), [dx, dy] = DIRS8[dir];
    const [x0, y0] = muzzleAt(me, own, delay);
    const reach = 2 * clearRay(game, x0, y0, dx, dy, 2 * (own.remaining - delay));
    for (let i = 1; i <= reach; i++) {
      const elapsed = 2 * delay + i;
      if (best && elapsed >= best.elapsed) break;
      const x = x0 + dx * i / 2, y = y0 + dy * i / 2;
      if (threats.some(({shell: s, impact}) => !(delay && canceledBeforeFire.has(s)) && elapsed < impact &&
          (x - s.x - s.dx * elapsed / 2) ** 2 + (y - s.y - s.dy * elapsed / 2) ** 2 < 0.25)) {
        best = {dir, elapsed};
        break;
      }
    }
  }
  return best;
}

function interceptShot(me, game, shells, dir, rivals) {
  if (!shells.length || me.ammo < 1 || me.fireCd > 1) return null;
  const points = motion(me, dir);
  const guard = me.effects?.spawn_guard || 0;
  const threats = [];
  for (const s of shells) {
    if (s.owner === me.seat) continue;
    for (let i = 1; i <= s.samples; i++) {
      // Movement completes before both projectile half-steps of this tick.
      const [x, y] = points[i + i % 2];
      const ux = x - s.x - s.dx * i / 2, uy = y - s.y - s.dy * i / 2;
      // Half-tile separation is still time to clash before tank contact.
      if (ux * ux + uy * uy >= 0.25) continue;
      if (i / 2 >= guard && i > 1) threats.push({shell: s, impact: i});
      break;
    }
  }
  // Aim during the final cooldown tick; the queued shot is ready next tick.
  // Keep the current body schedule and require the same visible-path checks.
  if (me.fireCd === 1) return threats.length && dir !== null ?
    interceptPlannedPath(me, game, shells, rivals, threats) : null;
  if (!threats.length) return interceptCommittedMove(me, game, shells, rivals);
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
  return best || interceptCommittedMove(me, game, shells, rivals) ||
    (dir !== null ? interceptPlannedPath(me, game, shells, rivals, threats) : null);
}

// Turn during the current move, then fire before or alongside the next body
// command to intercept a visible shell threatening the selected path.
function interceptPlannedPath(me, game, shells, rivals, threats) {
  const own = committedMove(me);
  if (own.remaining < 1) return null;
  const canceledBeforeFire = visibleClashesDuringAim(me, rivals, shells);
  // A visible rival can consume the incoming shell before our next-tick shot.
  // Use only guaranteed current-tick contact: committed movement, or a disk
  // containing every possible first movement step of a stationary rival.
  const stoppedBeforeFire = new Set();
  for (const s of shells) for (let half = 1; half <= Math.min(2, s.samples); half++) {
    const x = s.x + s.dx * half / 2, y = s.y + s.dy * half / 2;
    if (rivals.some(r => {
      if (r.seat === s.owner || r.effects?.spawn_guard) return false;
      const p = r.moving ? targetAt(r, committedMove(r, true), 1) : [r.x, r.y];
      const uncertainty = r.moving ? 0 : r.effects?.boost ? 0.5 : 1 / 3;
      return Math.hypot(x - p[0], y - p[1]) + uncertainty < 0.5;
    })) stoppedBeforeFire.add(s);
  }
  const [x0, y0] = muzzleAt(me, own, 1);
  let best = null;
  for (let dir = 0; dir < 8; dir++) {
    if (dir === me.turret) continue;
    const [dx, dy] = DIRS8[dir];
    const reach = 2 * clearRay(game, x0, y0, dx, dy, SAMPLES - 2);
    for (let i = 1; i <= reach; i++) {
      const elapsed = 2 + i;
      if (best && elapsed >= best.elapsed) break;
      const x = x0 + dx * i / 2, y = y0 + dy * i / 2;
      if (threats.some(({shell: s, impact}) => !canceledBeforeFire.has(s) && !stoppedBeforeFire.has(s) && elapsed < impact &&
          (x - s.x - s.dx * elapsed / 2) ** 2 + (y - s.y - s.dy * elapsed / 2) ** 2 < 0.25)) {
        best = {dir, elapsed};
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
function reactionRays(game, rivals, extraStep = true, currentTurretOnly = false) {
  const rays = [];
  for (const r of rivals) {
    const move = committedMove(r, true);
    function add(x, y, ready, confidence, lastLaunch = LOOK_TICKS) {
      for (let d = 0; d < 8; d++) {
        if (currentTurretOnly && d !== r.turret) continue;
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

function imminentCrossfire(me, game, rivals, dir) {
  if (me.hp < 2 || rivals.length < me.hp || (me.effects?.spawn_guard || 0) > 1) return false;
  // Movement finishes before both shell half-steps. Only consider a shot
  // from each current turret this tick; enemy cooldowns are not observable.
  const [x, y] = motion(me, dir)[2];
  let threats = 0;
  for (const rival of rivals) {
    const [sx, sy] = muzzleAt(rival, committedMove(rival, true), 0);
    const [dx, dy] = DIRS8[rival.turret];
    const halves = 2 * clearRay(game, sx, sy, dx, dy, 2);
    for (let half = 1; half <= halves; half++) {
      if ((x - sx - dx * half / 2) ** 2 + (y - sy - dy * half / 2) ** 2 < 0.25) {
        if (++threats >= me.hp) return true;
        break;
      }
    }
  }
  return false;
}

// Extend a visible own straight ray through the selected step's first escape
// tick. Keep the extra tail as a route preference, without new shield/fire use.
function ownEscapeRisk(me, dir, shells, directThreats) {
  if (dir === null || me.effects?.boost) return 0;
  const limit = Math.min(8, committedMove(me).remaining + turns(me.hull, dir) + 4);
  if (limit <= LOOK_TICKS) return 0;
  const points = motion(me, dir, limit);
  const guard = me.effects?.spawn_guard || 0, shield = me.effects?.shield || 0;
  for (const s of shells) {
    if (s.owner !== me.seat || directThreats.has(s)) continue;
    for (let i = SAMPLES + 1; i <= Math.min(s.ownSamples, limit * 2); i++) {
      const t = Math.ceil(i / 2);
      if (t <= guard || (t <= shield && me.shieldHp > 0)) continue;
      const [x, y] = points[2 * t];
      if ((x - s.x - s.dx * i / 2) ** 2 + (y - s.y - s.dy * i / 2) ** 2 < 0.25) return 2.5;
    }
  }
  return 0;
}

function risk(me, dir, shells, rays, blasts, response = [], strictShells = false) {
  const points = motion(me, dir), hits = [], directThreats = new Set();
  const fx = me.effects || {}, guard = fx.spawn_guard || 0, shield = fx.shield || 0;
  let nearMisses = 0;
  for (const s of shells) {
    let near = false, hit = false;
    for (let i = strictShells ? 1 : 0; i <= s.samples; i++) {
      const [x, y] = points[strictShells ? i + i % 2 : i];
      const dx = x - (s.x + s.dx * i / 2), dy = y - (s.y + s.dy * i / 2);
      const distance2 = dx * dx + dy * dy;
      if (strictShells ? distance2 < 0.25 : distance2 <= 0.31) {
        hits.push([i / 2, 1]); directThreats.add(s); hit = true; break;
      }
      const t = Math.ceil(i / 2);
      if (strictShells && distance2 <= 0.31 && t > guard && !(t <= shield && me.shieldHp > 0)) near = true;
    }
    if (near && !hit) nearMisses++;
  }
  for (const b of blasts.bombs) {
    if (b.fuse < 1 || b.fuse > LOOK_TICKS) continue;
    // The fuse is observed before the current tick's update.
    const t = b.fuse - 1;
    const [x, y] = points[t * 2];
    if (b.cells.has(key(Math.floor(x), Math.floor(y)))) hits.push([t, 2]);
  }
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
  // Look through the chosen step and its first possible escape tick. Once
  // that step is committed, a later observation may be too late to leave.
  let ricochetRisk = 0;
  const reflected = shells.filter(s => s.ricochet.length && !directThreats.has(s));
  if (reflected.length) {
    const future = motion(me, dir, 8), own = committedMove(me);
    // A wait allows another callback max(2, remaining + 1) ticks later. Include that
    // callback's first movement tick, when a centered contact is still too close.
    const waitLimit = Math.max(2, own.remaining + 1) + 1;
    const limit = Math.min(8, dir === null ? waitLimit : own.remaining + turns(me.hull, dir) + 4);
    for (const s of reflected) {
      for (let i = 1; i < s.ricochet.length && i <= 2 * limit; i++) {
        const t = Math.ceil(i / 2), p = s.ricochet[i];
        if (!p || t <= guard || (t <= shield && shieldHp > 0)) continue;
        const [x, y] = future[i + i % 2];
        if ((x - p[0]) ** 2 + (y - p[1]) ** 2 < 0.25) {
          ricochetRisk = 2.5;
          break;
        }
      }
      if (ricochetRisk) break;
    }
  }
  const healthWeight = me.hp <= 1 ? 2.4 : me.hp === 2 ? 1.45 : 0.85;
  return {
    cost: hpLoss * 5 + shieldLoss * 0.25 + (hpLoss >= me.hp ? 5 : 0) +
      (exposure + nearMisses * 0.25) * healthWeight + responseRisk +
      Math.max(ricochetRisk, ownEscapeRisk(me, dir, shells, directThreats)),
    hpLoss, firstHit, exposure,
  };
}

function pickupRoute(me, game, avoid, kind, maxSteps) {
  const goals = new Set();
  for (const p of game.pickups) if (p.kind === kind) goals.add(key(Math.floor(p.x), Math.floor(p.y)));
  return goals.size ? route(game, me.cell, (x, y) => goals.has(key(x, y)), avoid, maxSteps) : null;
}

function nearStarRoute(me, game, avoid, rivals = []) {
  const path = pickupRoute(me, game, avoid, 'star');
  if (me.hp < 2 || me.effects?.boost || !path ||
      path.dir === null || path.steps > 4) return path;
  let chosen = path, firstTurns = turns(me.hull, path.dir);
  if (!firstTurns) return path;
  // Reduce initial turns only when both the original and proposed step have
  // zero cost in the existing movement model, including strict shell contact.
  const shells = shellRays(me, game, rivals), rays = aimRays(game, rivals), blasts = blastZones(game);
  const safe = dir => risk(me, dir, shells, rays, blasts).cost === 0 &&
    risk(me, dir, shells, rays, blasts, [], true).cost === 0;
  if (!safe(path.dir)) return path;
  const goals = new Set(game.pickups.filter(p => p.kind === 'star').map(p => key(Math.floor(p.x), Math.floor(p.y))));
  const reserved = new Set(rivals.filter(r => r.moving).map(r => {
    const move = committedMove(r, true);
    return key(Math.floor(move.cx), Math.floor(move.cy));
  }));
  for (let dir = 0; dir < 4 && firstTurns > 0; dir++) {
    const nextTurns = turns(me.hull, dir), cell = me.cell.map((v, i) => v + DIRS4[dir][i]);
    if (nextTurns >= firstTurns || !game.passable(...cell) ||
        avoid.has(key(...cell)) || reserved.has(key(...cell))) continue;
    const rest = route(game, cell, (x, y) => goals.has(key(x, y)), avoid, path.steps - 1);
    if (rest && rest.steps + 1 === path.steps && safe(dir)) {
      chosen = {dir, steps: path.steps};
      firstTurns = nextTurns;
    }
  }
  return chosen;
}

// Prefer a reachable exit from close combat while the shield cannot protect
// this step. This is a strategic route preference; visible shell risk is still
// checked before any movement command is emitted.
function vulnerableRange(me) {
  if (me.hp > 2 || me.skillCd <= 3 || me.shieldHp ||
      (me.effects?.spawn_guard || 0) > 4) return 0;
  return me.hp === 1 ? 4.5 : 2.5;
}

let retreatMemory = null;
let retreatSteps = [];
let retreatGoalMemory = null;

function continueRetreatGoal(me, rivals, game, avoid) {
  const goal = retreatGoalMemory;
  if (!goal) return null;
  if (game.tick <= goal.tick || game.tick > goal.expires || me.lives !== goal.lives ||
      me.hp > goal.hp || !vulnerableRange(me) ||
      (me.cell[0] === goal.goal[0] && me.cell[1] === goal.goal[1])) {
    retreatGoalMemory = null;
    return null;
  }
  // Confirm the issued first step from legal own motion before continuing it.
  if (me.cell[0] !== goal.exit[0] || me.cell[1] !== goal.exit[1] ||
      (me.moving && me.hull !== goal.heading)) return null;
  const visible = new Set(rivals.map(r => r.seat)), enemies = [];
  for (const seat of goal.enemies) {
    const old = recentRivalGuardMemory.get(seat);
    if (visible.has(seat) || !old || game.tick - old.tick < 1 || game.tick - old.tick > 8 ||
        !game.scoreboard.some(r => r.seat === seat && r.alive && r.lives > 0)) {
      retreatGoalMemory = null;
      return null;
    }
    enemies.push(committedMove(old.rival, true));
  }
  // A nearby visible star remains available before this short continuation.
  if (pickupRoute(me, game, avoid, 'star', 2)) return null;
  const path = route(game, me.cell, (x, y) => x === goal.goal[0] && y === goal.goal[1], avoid, 2);
  if (!path || path.dir === null) {
    retreatGoalMemory = null;
    return null;
  }
  const next = me.cell.map((v, i) => v + DIRS4[path.dir][i]);
  if (!enemies.every(r => Math.hypot(next[0] + .5 - r.cx, next[1] + .5 - r.cy) >
      Math.hypot(me.cell[0] + .5 - r.cx, me.cell[1] + .5 - r.cy))) return null;
  return {...path, goal: [...goal.goal], retreating: true,
    continuingRetreat: true, objective: 'retreat_continue'};
}

function recordRetreatGoal(me, rivals, game, out) {
  let heading = me.hull;
  for (const command of out.commands) {
    if (command.type === 'turn') heading = (heading + (command.side === 'right' ? 1 : 3)) % 4;
    if (command.type !== 'go') continue;
    const intent = game.retreatGoalIntent;
    if (!intent?.retreating || heading !== intent.dir || !intent.goal ||
        (!intent.continuingRetreat && intent.steps <= 1)) {
      retreatGoalMemory = null;
      return;
    }
    const old = intent.continuingRetreat ? retreatGoalMemory : null;
    const enemies = old ? old.enemies : rivals.filter(r => {
      const move = committedMove(r, true);
      return Math.hypot(me.x - move.cx, me.y - move.cy) < vulnerableRange(me);
    }).map(r => r.seat);
    if (!enemies.length) return;
    retreatGoalMemory = {tick: game.tick, expires: old ? old.expires : game.tick + 12,
      lives: me.lives, hp: old ? old.hp : me.hp, heading, enemies: [...enemies],
      exit: me.cell.map((v, i) => v + DIRS4[heading][i]), goal: [...intent.goal]};
    return;
  }
}
function recentRetreatCells(me, rivals, game) {
  retreatSteps = retreatSteps.filter(s => game.tick >= s.tick && game.tick - s.tick <= 12 &&
    s.lives === me.lives && me.hp <= s.hp);
  const blocked = new Set(), reach = vulnerableRange(me);
  if (!reach || me.moving) return blocked;
  const visible = new Set(rivals.map(r => r.seat));
  for (const step of retreatSteps) {
    if (game.tick <= step.tick || me.cell[0] !== step.exit[0] || me.cell[1] !== step.exit[1]) continue;
    for (const seat of step.enemies) {
      const old = recentRivalGuardMemory.get(seat);
      if (!old || visible.has(seat) || game.tick - old.tick < 1 || game.tick - old.tick > 8 ||
          !game.scoreboard.some(r => r.seat === seat && r.alive && r.lives > 0)) continue;
      const r = committedMove(old.rival, true);
      const before = Math.hypot(me.x - r.cx, me.y - r.cy);
      const back = Math.hypot(step.origin[0] + .5 - r.cx, step.origin[1] + .5 - r.cy);
      if (back < reach && back < before) blocked.add(key(...step.origin));
    }
  }
  return blocked;
}

function recordRetreatStep(me, rivals, game, out) {
  if (!game.retreatRequested) return;
  let heading = me.hull;
  for (const command of out.commands) {
    if (command.type === 'turn') heading = (heading + (command.side === 'right' ? 1 : 3)) % 4;
    if (command.type !== 'go') continue;
    const reach = vulnerableRange(me);
    const enemies = rivals.filter(r => {
      const move = committedMove(r, true);
      return Math.hypot(me.x - move.cx, me.y - move.cy) < reach;
    }).map(r => r.seat);
    if (enemies.length) retreatSteps.push({tick:game.tick,lives:me.lives,hp:me.hp,
      origin:[...me.cell],exit:me.cell.map((v,i) => v + DIRS4[heading][i]),enemies});
    break;
  }
}

function retreatPlan(me, game, rivals, avoid) {
  const reach = vulnerableRange(me);
  if (!reach) return null;
  const enemies = rivals.map(r => committedMove(r, true));
  if (!enemies.some(r => Math.hypot(r.cx - me.x, r.cy - me.y) < reach)) return null;
  function pressure(x, y) {
    let cost = 0;
    for (const r of enemies) {
      const d = Math.hypot(x + 0.5 - r.cx, y + 0.5 - r.cy);
      cost += 0.18 * Math.max(0, 5 - d) ** 2;
      if (d < 7 && shotDir(game, [Math.floor(r.cx), Math.floor(r.cy)], [x, y]) >= 0) cost += 0.8;
    }
    if (game.tile(x, y) === 'g') cost -= 0.35;
    return cost;
  }
  const originCost = pressure(...me.cell);
  let best = null, bestCost = originCost - 0.25;
  const queue = [[...me.cell, null, 0]], seen = new Set([key(...me.cell)]);
  for (let i = 0; i < queue.length; i++) {
    const [x, y, dir, steps] = queue[i];
    if (steps) {
      const cost = pressure(x, y) + 0.12 * steps + 0.05 * turns(me.hull, dir);
      if (cost < bestCost) {
        bestCost = cost;
        best = {dir, steps, retreating: true, goal: [x, y], objective: 'retreat'};
      }
    }
    if (steps === 3) continue;
    for (let h = 0; h < 4; h++) {
      const nx = x + DIRS4[h][0], ny = y + DIRS4[h][1], id = key(nx, ny);
      if (seen.has(id) || !game.passable(nx, ny) || avoid.has(id)) continue;
      seen.add(id); queue.push([nx, ny, dir === null ? h : dir, steps + 1]);
    }
  }
  if (best) retreatMemory = {until: game.tick + Math.min(me.skillCd, 120),
    hp: me.hp, lives: me.lives};
  return best;
}

function strategicPlan(me, game, nearest, shots, occupied, blast, rivals = []) {
  if (retreatMemory && (game.tick >= retreatMemory.until || me.hp > retreatMemory.hp ||
      me.lives !== retreatMemory.lives || !vulnerableRange(me))) retreatMemory = null;
  if (blast.has(key(...me.cell))) {
    const escape = route(game, me.cell, (x, y) => !blast.has(key(x, y)), occupied);
    if (escape) return {dir: escape.dir, escaping: true, objective: 'blast_exit'};
  }
  const avoid = new Set([...occupied, ...blast]);
  let path;
  if (me.hp <= 2 && (path = pickupRoute(me, game, avoid, 'repair', 4))) return {...path, objective: 'repair'};
  const finisher = shots?.finisher && shots.elapsed <= 2;
  if (finisher && (me.hp > 1 || me.shieldHp || me.effects?.spawn_guard || me.skillCd === 0))
    return {dir: null, shoot: true, objective: 'finisher'};
  // A proposed exit only becomes a return restriction after a later legal
  // observation confirms arrival. Keep its old cell out of ordinary routes
  // briefly when the same nearby rival has just disappeared from view.
  const returnAvoid = new Set([...avoid, ...recentRetreatCells(me, rivals, game)]);
  const retreat = retreatPlan(me, game, rivals, returnAvoid);
  if (retreat) return retreat;
  const continuation = continueRetreatGoal(me, rivals, game, returnAvoid);
  if (continuation) return continuation;
  // Do not re-enter the same close fight on the next pickup decision. Keep
  // this space until HP/protection recovers; nearby repair above remains an
  // option, and tactical risk can still veto its first step.
  const spacing = retreatMemory ? vulnerableRange(me) : 0, navigationAvoid = new Set(returnAvoid);
  if (spacing) for (const rival of rivals) {
    const r = committedMove(rival, true), radius = Math.ceil(spacing);
    for (let y = Math.max(0, Math.floor(r.cy) - radius); y <= Math.min(game.size - 1, Math.floor(r.cy) + radius); y++)
      for (let x = Math.max(0, Math.floor(r.cx) - radius); x <= Math.min(game.size - 1, Math.floor(r.cx) + radius); x++)
        if (Math.hypot(x + 0.5 - r.cx, y + 0.5 - r.cy) < spacing) navigationAvoid.add(key(x, y));
  }
  if (me.ammo === 0 && (path = pickupRoute(me, game, navigationAvoid, 'ammo', 4))) return {...path, objective: 'ammo'};
  if ((path = nearStarRoute(me, game, navigationAvoid, rivals))) {
    if (me.hp === 1) {
      const repair = pickupRoute(me, game, avoid, 'repair', path.steps - 1);
      if (repair) return {...repair, objective: 'repair'};
    }
    // Observe again before committing another step from a moving tank. Its
    // current shot can still execute while the existing movement completes.
    if (shots && committedMove(me).remaining > 1) return {dir: null, shoot: true, objective: 'star_refresh'};
    return {...path, objective: 'star'};
  }
  if (shots && (!spacing || finisher)) return {dir: null, shoot: true, objective: 'fight'};
  const distantRepair = me.hp <= 2 ? pickupRoute(me, game, navigationAvoid, 'repair') : null;
  if (me.hp === 1 && distantRepair) return {...distantRepair, objective: 'repair'};
  if (me.ammo <= 2 && (path = pickupRoute(me, game, navigationAvoid, 'ammo'))) return {...path, objective: 'ammo'};
  const center = game.center.map(Math.floor);
  if (!spacing && nearest && nearest.range <= 6) {
    // A clear firing tile remains useful while the gun reloads.
    if (shotDir(game, me.cell, nearest.r.cell) >= 0) return {dir: null};
    path = route(game, me.cell, (x, y) => dist([x, y], center) <= 4 && shotDir(game, [x, y], nearest.r.cell) >= 0, returnAvoid);
    if (path) return path;
  }
  const central = route(game, me.cell, (x, y) => dist([x, y], center) <= 2.5 &&
    !navigationAvoid.has(key(x, y)), navigationAvoid);
  // With no other objective, wait in nearby central grass at one HP.
  if (me.hp === 1 && !nearest && !me.moving && !game.shells.length && !blast.size && central?.steps === 0 &&
      game.tile(...me.cell) !== 'g') {
    const cover = route(game, me.cell, (x, y) => game.tile(x, y) === 'g' &&
      dist([x, y], center) <= 2.5, returnAvoid, 3);
    if (cover) return cover;
  }
  if (me.hp === 2 && distantRepair && !central)
    return {dir: null, holdingForStars: true, blockedCentral: true};
  if (me.hp === 2 && distantRepair && central?.steps === 0)
    return {...central, holdingForStars: true};
  return central || {dir: null};
}

function onIdle(me, rivals, game, avoidCommitted = false) {
  rememberBombs(game);
  const occupied = new Set(), committedDestinations = new Set();
  let nearest = null;
  for (const r of rivals) {
    occupied.add(key(...r.cell));
    // A moving rival can still report the cell it is leaving. Collect only
    // adjacent destinations; decide below whether our selected step enters one.
    if (r.moving) {
      const destination = committedMove(r, true);
      const x = Math.floor(destination.cx), y = Math.floor(destination.cy);
      if (Math.abs(x - me.cell[0]) + Math.abs(y - me.cell[1]) === 1) committedDestinations.add(key(x, y));
    }
    const range = Math.hypot(r.x - me.x, r.y - me.y);
    if (!nearest || range < nearest.range) nearest = {r, range};
  }
  if (avoidCommitted) for (const destination of committedDestinations) occupied.add(destination);
  const attacks = attackOptions(me, game, rivals), blasts = blastZones(game);
  const intent = strategicPlan(me, game, nearest, attacks.best, occupied, blasts.union, rivals);
  game.retreatGoalIntent = intent;
  game.retreatRequested = intent.retreating === true;
  let dir = intent.dir;
  let shielding = false;
  let intercept = null;
  if (rivals.length || game.shells.length || blasts.bombs.length) {
    const shells = shellRays(me, game, rivals), rays = aimRays(game, rivals);
    const response = me.hp === 1 && !me.shieldHp && me.skillCd > 0 ? reactionRays(game, rivals) : [];
    let best = risk(me, dir, shells, rays, blasts, response);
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
        const danger = risk(me, next, shells, rays, blasts, response);
        if (danger.cost + penalty < bestCost) {
          dir = next; best = danger; bestCost = danger.cost + penalty;
        }
      }
    }
    // No commands have been queued yet. Replan at most once, only if the
    // chosen step enters a reserved cell; leave other moves and waits intact.
    if (!avoidCommitted && dir !== null) {
      const [dx, dy] = DIRS4[dir];
      if (committedDestinations.has(key(me.cell[0] + dx, me.cell[1] + dy)))
        return onIdle(me, rivals, game, true);
    }
    if (me.skillCd === 0 && !me.shieldHp &&
        ((best.hpLoss > 0 && best.firstHit <= 4) ||
         (me.hp <= 2 && nearest && nearest.range <= 3 && best.exposure > 0.85) ||
         (me.hp === 1 && imminentReaction(me, game, rivals, dir)) ||
         imminentCrossfire(me, game, rivals, dir))) {
      me.useSkill();
      shielding = true;
    }
    if (!shielding && best.hpLoss > 0) intercept = interceptShot(me, game, shells, dir, rivals);
  }
  if (dir !== null) {
    // One ready turret command can run on the same tick as a body command.
    if (intercept) {
      if (me.turret !== intercept.dir) me.aim(intercept.dir);
      me.fire();
    }
    else if (!intent.escaping) {
      if (!shielding && attacks.aimed) me.fire();
      // The body cannot start a new command this tick anyway. The ready gun
      // can fire right after shield without postponing the next body command.
      else if (shielding && committedMove(me).remaining > 1 &&
          attackOptions(me, game, rivals, 1).aimed) me.fire();
    }
    me.face(dir); me.go(); return;
  }
  const look = nearest ? game.dirTo(me.x, me.y, nearest.r.x, nearest.r.y) : me.turret;
  // A canceled repair trip used to allow this already-aligned shot while
  // moving. Keep the opportunity while waiting for a usable central route.
  if (!intercept && !shielding && intent.holdingForStars && attacks.aimed) {
    me.fire();
    if (intent.blockedCentral && (look === null || look === me.turret)) me.wait();
    return;
  }
  if (intercept || intent.shoot || (!intent.escaping && !intent.retreating && (intent.dir !== null || shielding))) {
    const shot = intercept || (shielding ? attackOptions(me, game, rivals, 1).best : attacks.best);
    if (shot) {
      if (me.turret !== shot.dir) me.aim(shot.dir);
      me.fire();
      return;
    }
  }
  if (look !== null && me.turret !== look) me.aim(look);
  else me.wait();
}

// Reconsider an unprotected own-shell contact after the original packet has
// been built. Its gun prefix stays at the same tick; only the next step changes.
function evadeOwnShell(me, rivals, game, out) {
  if (me.shieldHp || me.effects?.spawn_guard || me.effects?.boost ||
      out.commands.some(c => c.type === 'skill')) return;
  if (!game.shells.some(s => s.owner === me.seat)) return;
  const isBody = c => ['go', 'turn', 'wait'].includes(c.type);
  const first = out.commands.findIndex(isBody);
  if (first < 0 || first > 1 || (first && !['aim', 'fire'].includes(out.commands[0].type))) return;
  const body = out.commands.slice(first);
  if (body[body.length - 1].type !== 'go' || body.slice(0, -1).some(c => c.type !== 'turn')) return;
  let original = me.hull;
  for (const c of body.slice(0, -1)) original = (original + (c.side === 'right' ? 1 : 3)) % 4;
  const shells = shellRays(me, game, rivals), points = motion(me, original);
  const ownContact = shells.some(s => s.owner === me.seat &&
    Array.from({length: Math.min(8, s.samples)}, (_, i) => i + 1).some(i => {
      const [x, y] = points[i + i % 2];
      return (x - s.x - s.dx * i / 2) ** 2 + (y - s.y - s.dy * i / 2) ** 2 < 0.25;
    }));
  if (!ownContact) return;
  const blasts = blastZones(game);
  if (blasts.union.has(key(...me.cell))) return;
  const occupied = new Set();
  for (const r of rivals) {
    occupied.add(key(...r.cell));
    if (r.moving) {
      const move = committedMove(r, true);
      occupied.add(key(Math.floor(move.cx), Math.floor(move.cy)));
    }
  }
  const rays = aimRays(game, rivals);
  const response = me.hp === 1 && me.skillCd > 0 ? reactionRays(game, rivals) : [];
  let best = original, cost = risk(me, original, shells, rays, blasts, response, true).cost;
  for (let next = 0; next < 4; next++) {
    if (next === original) continue;
    const [dx, dy] = DIRS4[next], x = me.cell[0] + dx, y = me.cell[1] + dy;
    if (!game.passable(x, y) || occupied.has(key(x, y)) || blasts.union.has(key(x, y))) continue;
    const danger = risk(me, next, shells, rays, blasts, response, true);
    const score = danger.cost + 0.5 + 0.12 * turns(me.hull, next);
    if (danger.hpLoss === 0 && score < cost) { best = next; cost = score; }
  }
  if (best === original) return;
  const replacement = [];
  let hull = me.hull;
  while (hull !== best) {
    const side = (best - hull + 4) % 4 === 3 ? 'left' : 'right';
    replacement.push({type: 'turn', side});
    hull = (hull + (side === 'right' ? 1 : 3)) % 4;
  }
  replacement.push({type: 'go'});
  out.commands.splice(first, out.commands.length - first, ...replacement);
}

// Preserve a one-command gun prefix and the original body schedule while
// preparing a shield for the next tick, when its final cooldown tick ends.
function queueNextTickShield(me, rivals, game, out) {
  if (me.skill !== 'shield' || me.hp !== 1 || me.skillCd !== 1 || me.shieldHp ||
      !me.moving || committedMove(me).remaining < 1 || me.effects?.boost ||
      (me.effects?.spawn_guard || 0) >= 2 || out.commands.length > 14) return;
  const body = c => c.type === 'go' || c.type === 'turn' || c.type === 'wait';
  const first = out.commands.findIndex(body);
  const prefix = first < 0 ? out.commands.length : first;
  // Two existing gun commands already occupy both ticks. A skill in that
  // window would displace a shot or postpone the next body/observation.
  if (prefix > 1 || !out.commands.length ||
      (prefix && !['aim', 'fire', 'bomb'].includes(out.commands[0].type)) ||
      (first >= 0 && !out.commands.slice(first).every(body))) return;
  let dir = null, hull = me.hull;
  for (const command of out.commands.slice(prefix)) {
    if (command.type === 'turn') hull = (hull + (command.side === 'right' ? 1 : 3)) % 4;
    else if (command.type === 'go') { dir = hull; break; }
    else if (command.type === 'wait') break;
  }
  const points = motion(me, dir), now = points[2], next = points[4];
  const blasts = blastZones(game), shells = shellRays(me, game, rivals);
  const canceled = visibleClashesDuringAim(me, rivals, shells);
  const touches = (s, p, half) =>
    (p[0] - s.x - s.dx * half / 2) ** 2 + (p[1] - s.y - s.dy * half / 2) ** 2 < 0.25;
  const firing = prefix && out.commands[0].type === 'fire';
  let knownNext = false, knownNow = false;
  for (const s of shells) {
    if (canceled.has(s)) continue;
    const current = [1, 2].some(i => i <= s.samples && touches(s, now, i));
    if (current) { knownNow = true; continue; }
    // Keep an existing interception, but another ray can still arrive next
    // tick after that first projectile has already clashed or hit a target.
    if ([3, 4].some(i => i <= s.samples && touches(s, next, i))) knownNext = true;
  }
  for (const bomb of blasts.bombs) {
    if (bomb.fuse === 1 && bomb.cells.has(key(Math.floor(now[0]), Math.floor(now[1])))) knownNow = true;
    if (bomb.fuse === 2 && bomb.cells.has(key(Math.floor(next[0]), Math.floor(next[1])))) knownNext = true;
  }
  if (knownNow && !firing && !(me.effects?.spawn_guard || 0)) return;
  // Keep the existing opponent movement/turn model, but test only the tick
  // actually protected by this delayed skill, rather than the current tick.
  const possibleNext = reactionExposure(next[0], next[1], 2, reactionRays(game, rivals, false)) > 0;
  if (!knownNext && !possibleNext) return;
  if (prefix) out.commands.splice(1, 0, {type: 'skill'});
  else out.commands.unshift({type: 'aim', dir: me.turret}, {type: 'skill'});
}

// Reobserve before the next body command when a visible enemy's current
// turret can meet the route after its committed move. Keep the gun prefix.
function refreshBeforeAlignedThirdTick(me, rivals, game, out) {
  if (me.skill !== 'shield' || me.hp !== 1 || me.shieldHp ||
      me.effects?.boost || (me.effects?.spawn_guard || 0) >= 3 ||
      committedMove(me).remaining !== 2 ||
      out.commands.some(c => c.type === 'skill')) return;
  const bodyCommand = c => ['turn', 'go', 'wait'].includes(c.type);
  const first = out.commands.findIndex(bodyCommand);
  if (first < 0 || first > 2 ||
      !out.commands.slice(0, first).every(c => ['aim', 'fire', 'bomb'].includes(c.type))) return;
  const body = out.commands.slice(first);
  if (body[body.length - 1].type !== 'go' ||
      body.slice(0, -1).some(c => c.type !== 'turn')) return;
  let dir = me.hull;
  for (const c of body.slice(0, -1)) dir = (dir + (c.side === 'right' ? 1 : 3)) % 4;
  const [x, y] = motion(me, dir)[6];
  // Old and completed muzzle cells have different legal launch intervals.
  // No hypothetical turret turn or extra enemy body step is added here.
  for (const ray of reactionRays(game, rivals, false, true)) {
    for (let launch = ray.fireAt; launch <= Math.min(3, ray.lastLaunch); launch++) {
      const lastHalf = 2 * (3 - launch + 1);
      for (const half of [lastHalf - 1, lastHalf]) {
        if (half > 2 * ray.reach) continue;
        if ((x - ray.x - ray.dx * half / 2) ** 2 +
            (y - ray.y - ray.dy * half / 2) ** 2 < 0.25) {
          out.commands.splice(first);
          return;
        }
      }
    }
  }
}

// Prepare a turret while the current move continues; the next observation
// decides whether an incoming shell actually requires a shot.
function refreshPreaimDirections(me, rivals, game) {
  const positions = motion(me, null, 3), [cx, cy] = positions[6], choices = [];
  function add(ray, launch, observed) {
    const limit = 2 * (3 - launch + 1);
    let contact = null;
    for (let half = 1; half <= limit && half <= 2 * ray.reach; half++) {
      const tick = launch - 1 + Math.ceil(half / 2), [x, y] = positions[2 * tick];
      const sx = ray.x + ray.dx * half / 2, sy = ray.y + ray.dy * half / 2;
      if ((x - sx) ** 2 + (y - sy) ** 2 < 0.25) {
        contact = {tick, half};
        break;
      }
    }
    if (!contact || contact.tick !== 3 || contact.half !== limit) return;
    const sx = ray.x + ray.dx * (limit - 1) / 2;
    const sy = ray.y + ray.dy * (limit - 1) / 2;
    if ((cx - ray.dx / 2 - sx) ** 2 + (cy - ray.dy / 2 - sy) ** 2 >= 0.25) return;
    const dir = DIRS8.findIndex(([dx, dy]) => dx === -ray.dx && dy === -ray.dy);
    choices.push({dir, flight: 3 - launch + 1, range: Math.hypot(cx - ray.x, cy - ray.y), observed});
  }
  for (const shell of game.shells) {
    if (shell.owner === me.seat) continue;
    const [dx, dy] = DIRS8[shell.dir];
    add({x: shell.x, y: shell.y, dx, dy,
      reach: clearRay(game, shell.x, shell.y, dx, dy, 6)}, 1, true);
  }
  for (const ray of reactionRays(game, rivals, false, true))
    for (let launch = ray.fireAt; launch <= Math.min(2, ray.lastLaunch); launch++) add(ray, launch, false);
  return choices;
}

// Keep a ready one-tick finishing direction from the completed own muzzle.
// Use the rival's already committed destination, without adding another move.
function committedRefreshFinisher(me, rivals, game) {
  const own = committedMove(me), [dx, dy] = DIRS8[me.turret];
  const reach = 2 * clearRay(game, own.cx, own.cy, dx, dy, 2);
  for (const rival of rivals) {
    if (!rival.moving || rival.hp !== 1 || (rival.effects?.shield || 0) > 2 ||
        (rival.effects?.spawn_guard || 0) > 2) continue;
    const move = committedMove(rival, true);
    if (move.remaining > 2) continue;
    for (let half = 1; half <= Math.min(2, reach); half++) {
      if ((own.cx + dx * half / 2 - move.cx) ** 2 +
          (own.cy + dy * half / 2 - move.cy) ** 2 < 0.25) return true;
    }
  }
  return false;
}

function chooseRefreshPreaim(me, rivals, game, out) {
  if (me.skill !== 'shield' || me.hp !== 1 || me.shieldHp ||
      me.effects?.boost || (me.effects?.spawn_guard || 0) >= 3 ||
      committedMove(me).remaining !== 2) return null;
  const shieldReady = me.skillCd <= 2;
  const gunReady = me.fireCd <= 2 && (me.ammo >= 1 || (me.reload > 0 && me.reload <= 2));
  if (!shieldReady && !gunReady) return null;
  const body = out.commands;
  if (body.length && !(body.length === 1 && body[0].type === 'wait') &&
      !(body.length <= 3 && body[body.length - 1].type === 'go' &&
        body.slice(0, -1).every(c => c.type === 'turn'))) return null;
  const choices = refreshPreaimDirections(me, rivals, game);
  const observed = choices.filter(c => c.observed), priority = observed.length ? observed : choices;
  if (!priority.length) return null;
  if (shieldReady) return body.length ? {...priority[0], dir: me.turret, turn: false, defense: 'shield'} : null;
  // Preserve a gun that already covers the highest-priority arrival, and
  // leave only its future body suffix for the newly available callback.
  const covered = priority.find(c => c.dir === me.turret);
  if (covered) return body.length ? {...covered, turn: false, defense: 'gun'} : null;
  // A visible projectile still takes priority. Do not give up a short,
  // already aligned finisher for a merely possible future enemy launch.
  if (!observed.length && committedRefreshFinisher(me, rivals, game)) return null;
  // A shorter flight offers less reaction time. Duplicate muzzle/launch
  // possibilities do not increase a direction's priority.
  priority.sort((a, b) => a.flight - b.flight || a.range - b.range || a.dir - b.dir);
  return {...priority[0], turn: true, defense: 'gun'};
}

function prepareRefreshInterception(me, rivals, game, out) {
  const choice = chooseRefreshPreaim(me, rivals, game, out);
  if (choice) {
    out.commands.splice(0);
    if (choice.turn) out.commands.push({type: 'aim', dir: choice.dir});
  }
}

// Keep only recent legal rival observations. Missing rivals may still move
// along their last heading; this is a possible firing lane, not a known shot.
const recentRivalGuardMemory = new Map();
let recentRivalGuardTick = -1;
function observeRecentRivals(me, rivals, game) {
  if (game.tick < recentRivalGuardTick) recentRivalGuardMemory.clear();
  recentRivalGuardTick = game.tick;
  for (const [seat, old] of recentRivalGuardMemory)
    if (game.tick - old.tick > 8) recentRivalGuardMemory.delete(seat);
  for (const r of rivals) recentRivalGuardMemory.set(r.seat, {
    tick:game.tick, rival:{...r,cell:[...r.cell],effects:{...r.effects}},
  });
}

function recentRivalGuardReason(me, rivals, game, out) {
  if (me.skill !== 'shield' || me.hp !== 1 || me.lives !== 1 || me.shieldHp || me.skillCd !== 0 ||
      me.moving || (me.effects?.spawn_guard || 0) > 0 ||
      game.tile(...me.cell) !== '.' ||
      out.commands.length !== 1 || out.commands[0].type !== 'wait') return null;
  const visible = new Set(rivals.map(r=>r.seat));
  for (const [seat, old] of recentRivalGuardMemory) {
    const age = game.tick - old.tick;
    if (age < 2 || age > 8 || visible.has(seat) ||
        !game.scoreboard.some(r=>r.seat===seat&&r.alive&&r.lives>0)) continue;
    const r = old.rival, move = committedMove(r, true), [hx,hy] = DIRS4[r.hull];
    const [dx,dy] = DIRS8[r.turret];
    const duration = (r.effects?.boost || 0) > age ? 2 : 3;
    for (let step=0;step<=2;step++) {
      const x = move.cx+hx*step, y = move.cy+hy*step;
      if (!game.passable(Math.floor(x),Math.floor(y))) break;
      // A muzzle can reach the destination on the final movement tick.
      const ready = Math.max(0,move.remaining+step*duration-1);
      const launch = Math.max(1,ready-age+1);
      if (launch>2) continue;
      const halves = 2*clearRay(game,x,y,dx,dy,2*(3-launch));
      for (let half=1;half<=halves;half++) {
        const tick = launch-1+Math.ceil(half/2);
        if ((me.x-x-dx*half/2)**2+(me.y-y-dy*half/2)**2<.25)
          return {seat,last_observed:old.tick,age,muzzle:[x,y],launch,impact_tick:tick,half};
      }
    }
  }
  return null;
}

function guardRecentRivalWait(me, rivals, game, out) {
  const reason=recentRivalGuardReason(me,rivals,game,out);
  if (reason) out.commands.unshift({type:'skill'});
}

const starStageSites = new Map();
let starStageTick = -1;
function rememberStarSites(game) {
  if (game.tick < starStageTick) starStageSites.clear();
  starStageTick = game.tick;
  for (const p of game.pickups) if (p.kind === 'star') {
    const cell = [Math.floor(p.x), Math.floor(p.y)];
    starStageSites.set(key(...cell), cell);
  }
}

function starStageDistances(game, goal) {
  const n = game.size, distances = new Int16Array(n * n).fill(-1);
  const first = goal[1] * n + goal[0], queue = [first];
  distances[first] = 0;
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head], x = id % n, y = Math.floor(id / n);
    for (const [dx, dy] of DIRS4) {
      const nx = x + dx, ny = y + dy, next = ny * n + nx;
      if (!game.passable(nx, ny) || distances[next] !== -1) continue;
      distances[next] = distances[id] + 1;
      queue.push(next);
    }
  }
  return distances;
}

function starStageScore(maps, id) {
  let max = 0, sum = 0;
  for (const distances of maps) {
    if (distances[id] < 0) return null;
    max = Math.max(max, distances[id]); sum += distances[id];
  }
  return {max, sum};
}

function betterStarWaitingCell(me, game) {
  const sites = Array.from(starStageSites.values()).filter(p => game.passable(...p));
  if (sites.length < 3) return null;
  const n = game.size, maps = sites.map(p => starStageDistances(game, p));
  const own = starStageDistances(game, me.cell), current = starStageScore(maps, me.cell[1] * n + me.cell[0]);
  if (!current) return null;
  let best = null;
  for (let id = 0; id < own.length; id++) {
    if (own[id] < 0 || own[id] > 3) continue;
    const score = starStageScore(maps, id);
    if (!score) continue;
    if (!best || score.max < best.max || (score.max === best.max &&
        (score.sum < best.sum || (score.sum === best.sum && own[id] < best.travel)))) {
      best = {...score, cell: [id % n, Math.floor(id / n)], travel: own[id]};
    }
  }
  if (!best || best.max >= current.max) return null;
  const path = route(game, me.cell, (x, y) => x === best.cell[0] && y === best.cell[1], new Set());
  if (!path || path.dir === null) return null;
  return {...best, current, dir: path.dir};
}

// Reposition only an otherwise idle, well supplied tank. Star sites come from
// this game's earlier legal observations; future spawns are not assumed.
function stageForStars(me, rivals, game, out) {
  rememberStarSites(game);
  if (me.skill !== 'shield' || me.hp !== 3 || me.ammo < 3 || me.moving || me.effects?.boost ||
      rivals.length || game.shells.length || game.bombs.length || game.pickups.some(p => p.kind === 'star') ||
      out.commands.length !== 1 || out.commands[0].type !== 'wait' ||
      (!me.shieldHp && me.skillCd !== 0)) return;
  const best = betterStarWaitingCell(me, game);
  if (!best) return;
  const firstStepTicks = turns(me.hull, best.dir) + 3;
  if (me.shieldHp && (me.effects?.shield || 0) < firstStepTicks) return;
  const commands = [];
  let hull = me.hull;
  while (hull !== best.dir) {
    const side = (best.dir - hull + 4) % 4 === 3 ? 'left' : 'right';
    commands.push({type: 'turn', side});
    hull = (hull + (side === 'right' ? 1 : 3)) % 4;
  }
  commands.push({type: 'go'});
  out.commands.splice(0, 1, ...commands);
}

// A ready shield is not protection until a skill command has actually run.
// Avoid optional fast returns at one HP. At higher HP, keep attacking moving
// or unshielded targets; only reject shots aimed solely at still shielded rivals.
function skipFastOwnReturn(me, rivals, game, out) {
  if (me.skill !== 'shield' || me.fireCd !== 0 || me.ammo < 1 ||
      me.shieldHp || me.effects?.spawn_guard || me.effects?.boost || game.shells.length) return;
  // A blocked central route keeps its original body wait after the shot.
  // Apply the same return filter to its gun prefix without removing that wait.
  const waiting = game.retreatGoalIntent?.blockedCentral && out.commands[out.commands.length - 1]?.type === 'wait';
  const gunEnd = out.commands.length - Number(Boolean(waiting));
  if (gunEnd < 1 || gunEnd > 2 || out.commands[gunEnd - 1].type !== 'fire' ||
      (gunEnd === 2 && out.commands[0].type !== 'aim')) return;
  const delay = gunEnd - 1;
  const dir = delay ? out.commands[0].dir : me.turret;
  const origin = muzzleAt(me, committedMove(me), delay);
  const shell = {x: origin[0], y: origin[1], dir, bounces: 0};
  const points = motion(me, null, delay + 4);
  const targets = rivals.map(r => ({rival: r, move: committedMove(r, true)}));
  let shieldedStillTarget = false, otherTarget = false;
  for (let half = 1; half <= 8; half++) {
    if (!advanceOwnRicochet(game, shell)) break;
    const tick = delay + Math.ceil(half / 2);
    if (!shell.bounces) {
      for (const {rival, move} of targets) {
        const p = targetAt(rival, move, tick);
        if ((p[0] - shell.x) ** 2 + (p[1] - shell.y) ** 2 > SHOT_CONTACT_RADIUS2) continue;
        if (!rival.moving && (rival.effects?.shield || 0) >= tick) shieldedStillTarget = true;
        else otherTarget = true;
      }
      continue;
    }
    const point = points[tick * 2];
    if ((me.hp === 1 || (shieldedStillTarget && !otherTarget)) &&
        (point[0] - shell.x) ** 2 + (point[1] - shell.y) ** 2 < 0.25) {
      out.commands.splice(gunEnd - 1, 1);
      return;
    }
  }
}

// The current move finishes before the earliest next body command. A short
// gun-only packet can refresh the observation at that same body-ready tick.
// Preserve existing guns and skills; no shield is spent on a possible shot.
function refreshTwoHpBody(me, rivals, game, out) {
  if (me.skill !== 'shield' || me.hp !== 2 || me.shieldHp || me.effects?.boost ||
      (me.effects?.spawn_guard || 0) >= 3 || committedMove(me).remaining !== 2 ||
      out.commands.some(c => c.type === 'skill')) return;
  const isBody = c => ['turn', 'go', 'wait'].includes(c.type);
  const first = out.commands.findIndex(isBody);
  if (first < 0 || first > 2 ||
      !out.commands.slice(0, first).every(c => ['aim', 'fire', 'bomb'].includes(c.type))) return;
  const body = out.commands.slice(first);
  const waiting = body.length === 1 && body[0].type === 'wait';
  if (!waiting && (body[body.length - 1].type !== 'go' ||
      body.slice(0, -1).some(c => c.type !== 'turn'))) return;
  let dir = waiting ? null : me.hull;
  if (!waiting) for (const c of body.slice(0, -1))
    dir = (dir + (c.side === 'right' ? 1 : 3)) % 4;
  const points = motion(me, dir, 3), guard = me.effects?.spawn_guard || 0;
  const touches = (p, x, y) => (p[0] - x) ** 2 + (p[1] - y) ** 2 < 0.25;
  for (const shell of shellRays(me, game, rivals)) {
    for (let half = 1; half <= 6; half++) {
      const tick = Math.ceil(half / 2);
      if (tick <= guard) continue;
      const p = points[tick * 2], bounce = shell.ricochet[half];
      if ((half <= shell.samples && touches(p, shell.x + shell.dx * half / 2,
          shell.y + shell.dy * half / 2)) || (bounce && touches(p, bounce[0], bounce[1]))) {
        out.commands.splice(first);
        return;
      }
    }
  }
  for (const bomb of blastZones(game).bombs) {
    const tick = bomb.fuse;
    if (tick < 1 || tick > 3 || tick <= guard) continue;
    const p = points[tick * 2];
    if (bomb.cells.has(key(Math.floor(p[0]), Math.floor(p[1])))) {
      out.commands.splice(first);
      return;
    }
  }
  // Keep each currently observed muzzle's legal launch interval. Do not
  // invent a turret turn, extra rival move, or hidden gun resource value.
  for (const ray of reactionRays(game, rivals, false, true)) {
    for (let launch = ray.fireAt; launch <= Math.min(3, ray.lastLaunch); launch++) {
      const lastHalf = Math.min(2 * (3 - launch + 1), 2 * ray.reach);
      for (let half = 1; half <= lastHalf; half++) {
        const tick = launch - 1 + Math.ceil(half / 2);
        if (tick <= guard) continue;
        if (touches(points[tick * 2], ray.x + ray.dx * half / 2, ray.y + ray.dy * half / 2)) {
          out.commands.splice(first);
          return;
        }
      }
    }
  }
}

// Reapply the established one-HP queue boundary to the current controller.
// The short gun prefix ends before the committed move frees the body; leave
// the next body choice to a fresh observation, including unseen new threats.
function refreshOneHpBody(me, rivals, game, out) {
  if (me.hp !== 1 || !me.moving || me.effects?.boost || committedMove(me).remaining !== 2) return;
  const body = c => c.type === 'go' || c.type === 'turn' || c.type === 'wait';
  const first = out.commands.findIndex(body);
  if (first >= 0 && first <= 2 && out.commands.slice(first).every(body))
    out.commands.splice(first);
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
// Finish the queued hull turn, then observe when its original go was ready.
// The one remaining movement tick keeps the first turn off this tick, so
// dropping the final go does not add an idle tick at the decision boundary.
function refreshOneHpTurn(me, rivals, game, out) {
  if (me.skill !== 'shield' || me.hp !== 1 || me.effects?.boost ||
      committedMove(me).remaining !== 1) return;
  const first = out.commands.findIndex(c => ['go', 'turn', 'wait'].includes(c.type));
  if (first < 0 || out.commands[first].type !== 'turn' ||
      !out.commands.slice(0, first).every(c => ['aim', 'fire', 'skill', 'bomb'].includes(c.type))) return;
  let end = first;
  while (out.commands[end]?.type === 'turn') end++;
  if (end - first > 2 || end !== out.commands.length - 1 || out.commands[end].type !== 'go') return;
  out.commands.pop();
}

function act(o) {
  if (o.first) { retreatMemory = null; retreatSteps = []; retreatGoalMemory = null; }
  let context;
  const out = TankKit.step(o, (...args) => {
    context = args;
    observeRecentRivals(...args);
    observeOwnBounces(args[0], args[2]);
    onIdle(...args);
  });
  queueNextTickShield(context[0], context[1], context[2], out);
  evadeOwnShell(context[0], context[1], context[2], out);
  refreshBeforeAlignedThirdTick(context[0], context[1], context[2], out);
  prepareRefreshInterception(context[0], context[1], context[2], out);
  guardRecentRivalWait(context[0], context[1], context[2], out);
  stageForStars(context[0], context[1], context[2], out);
  skipFastOwnReturn(context[0], context[1], context[2], out);
  refreshTwoHpBody(context[0], context[1], context[2], out);
  refreshOneHpBody(context[0], context[1], context[2], out);
  refreshOneHpTurn(context[0], context[1], context[2], out);
  recordRetreatGoal(context[0], context[1], context[2], out);
  recordPossibleOwnShots(context[0], context[2], out);
  recordRetreatStep(context[0], context[1], context[2], out);
  return out;
}
// ==== End of official tank driving kit ====
