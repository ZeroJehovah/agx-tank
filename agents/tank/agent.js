/* METHOD
 * 方法类别: 规则与状态机
 * 核心思路: 基于 AGX 的官方 Controller 示例，避险后争夺星核和补给。
 * 数据与训练: 只使用比赛提供的观察；没有训练参数。
 * 本版改动: 低血先找附近维修包、空弹先找附近弹药，按可通行路线选择补给。
END */
// Based on the official Controller example for AGX tank rsi-tank-3.1.
// https://agx.cool/#/docs/tank
const LOADOUT = 'shield';
// ---- shared helpers (plain JS; copy freely) ----
const DIRS4 = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const DIRS8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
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
function rivalCells(rivals) { const s = new Set(); for (const r of rivals) s.add(key(r.cell[0], r.cell[1])); return s; }
// Breadth-first search over passable tiles; returns the first hull direction and the full path.
function route(game, start, isGoal, avoid, limit) {
  const q = [[start[0], start[1], -1, 0, -1, -1]], seen = new Set([key(start[0], start[1])]);
  for (let h = 0; h < q.length && h < (limit || 600); h++) {
    const [x, y, first, d] = q[h];
    if (d > 0 && isGoal(x, y)) {
      const dirs = [];
      for (let i = h; q[i][4] >= 0; i = q[i][4]) dirs.unshift(q[i][5]);
      return {dir: first, dist: d, cell: [x, y], dirs};
    }
    for (let k = 0; k < 4; k++) {
      const nx = x + DIRS4[k][0], ny = y + DIRS4[k][1], id = key(nx, ny);
      if (seen.has(id) || !game.passable(nx, ny) || (avoid && avoid.has(id))) continue;
      seen.add(id); q.push([nx, ny, first < 0 ? k : first, d + 1, h, k]);
    }
  }
  return null;
}
// Queue a whole path, tracking the hull heading between turns.
function follow(me, dirs) {
  let h = me.hull;
  for (const d of dirs.slice(0, 5)) {
    while (h !== d) { if ((d - h + 4) % 4 === 3) { me.turn('left'); h = (h + 3) % 4; } else { me.turn('right'); h = (h + 1) % 4; } }
    me.go(1);
  }
}
function drive(me, dir, n) { me.face(dir); me.go(n || 1); }
function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
// An enemy shell whose path crosses my cell within the next four tiles.
function incoming(me, game) {
  for (const s of game.shells) {
    if (s.owner === me.seat) continue;
    const d = DIRS8[s.dir];
    for (let k = 0; k <= 8; k++) {
      const x = s.x + d[0] * k * 0.5, y = s.y + d[1] * k * 0.5;
      if (Math.abs(x - (me.cell[0] + 0.5)) < 0.6 && Math.abs(y - (me.cell[1] + 0.5)) < 0.6) return s;
    }
  }
  return null;
}
function dodge(me, game, avoid) {
  const s = incoming(me, game);
  if (!s) return false;
  const d = DIRS8[s.dir];
  for (const k of [0, 1, 2, 3]) {
    if (DIRS4[k][0] * d[0] + DIRS4[k][1] * d[1] !== 0) continue;
    const nx = me.cell[0] + DIRS4[k][0], ny = me.cell[1] + DIRS4[k][1];
    if (game.passable(nx, ny) && !avoid.has(key(nx, ny))) { drive(me, k); return true; }
  }
  return false;
}
function shootIfLined(me, game, rivals) {
  if (me.ammo < 1 || me.fireCd > 1) return false;
  let best = null;
  for (const r of rivals) {
    const d = shotDir(game, me.cell, r.cell);
    if (d >= 0 && (!best || dist(me.cell, r.cell) < best.range)) best = {dir: d, range: dist(me.cell, r.cell), r};
  }
  if (!best) return false;
  if (me.turret !== best.dir) me.aim(best.dir);
  me.fire();
  return best;
}
function nearest(me, list) {
  let best = null;
  for (const o of list) { const c = o.cell || [Math.floor(o.x), Math.floor(o.y)]; const d = dist(me.cell, c); if (!best || d < best.d) best = {o, c, d}; }
  return best;
}
// Cells covered by a live bomb's cross blast (conservative: ignores walls).
function blastCells(game) {
  const s = new Set();
  for (const b of game.bombs) {
    const bx = Math.floor(b.x), by = Math.floor(b.y);
    s.add(key(bx, by));
    for (const d of DIRS4) for (let k = 1; k <= 2; k++) s.add(key(bx + d[0] * k, by + d[1] * k));
  }
  return s;
}
function escapeBombs(me, game, avoid) {
  const danger = blastCells(game);
  if (!danger.has(key(me.cell[0], me.cell[1]))) return false;
  const r = route(game, me.cell, (x, y) => !danger.has(key(x, y)), avoid, 200);
  if (r) { follow(me, r.dirs); return true; }
  return false;
}
// Drop a bomb only with a planned escape out of its cross (and any other live blast), queued at once.
function bombAndRun(me, game, avoid) {
  if (me.bombActive || me.bombCd > 0) return false;
  const danger = blastCells(game);
  danger.add(key(me.cell[0], me.cell[1]));
  for (const d of DIRS4) for (let k = 1; k <= 2; k++) danger.add(key(me.cell[0] + d[0] * k, me.cell[1] + d[1] * k));
  const r = route(game, me.cell, (x, y) => !danger.has(key(x, y)), avoid, 200);
  if (!r || r.dist > 3) return false;
  me.bomb();
  follow(me, r.dirs);
  return true;
}
function goFor(me, game, avoid, isGoal, limit) {
  const r = route(game, me.cell, isGoal, avoid, limit);
  if (!r) return false;
  drive(me, r.dir);
  return true;
}
function pickup(game, kind) { return game.pickups.filter(p => p.kind === kind); }
function cellOf(o) { return [Math.floor(o.x), Math.floor(o.y)]; }
// ---- end helpers ----

function goForPickup(me, game, avoid, kind, maxSteps = Infinity) {
  const goals = new Set(pickup(game, kind).map(p => key(...cellOf(p))));
  if (!goals.size) return false;
  const r = route(game, me.cell, (x, y) => goals.has(key(x, y)), avoid);
  if (!r || r.dist > maxSteps) return false;
  drive(me, r.dir);
  return true;
}

function onIdle(me, rivals, game) {
  const avoid = rivalCells(rivals);
  const threat = incoming(me, game);
  const shielded = !!(me.effects && me.effects.shield);
  const canShield = !shielded && me.skillCd === 0;
  if (threat && canShield) me.useSkill();
  if (escapeBombs(me, game, avoid)) return;
  for (const c of blastCells(game)) avoid.add(c);
  if (!shielded && dodge(me, game, avoid)) return;
  if (me.hp <= 2 && goForPickup(me, game, avoid, 'repair', 4)) return;
  if (shootIfLined(me, game, rivals.filter(r => dist(me.cell, r.cell) <= 7))) return;
  if (!threat && rivals.length && me.hp <= 2 && canShield) me.useSkill();
  if (me.ammo === 0 && goForPickup(me, game, avoid, 'ammo', 4)) return;
  if (goForPickup(me, game, avoid, 'star')) return;
  if (me.hp <= 2 && goForPickup(me, game, avoid, 'repair')) return;
  if (me.ammo <= 2 && goForPickup(me, game, avoid, 'ammo')) return;
  const t = nearest(me, rivals);
  if (t && t.d <= 6 && goFor(me, game, avoid, (x, y) => shotDir(game, [x, y], t.c) >= 0 && dist([x, y], game.center.map(Math.floor)) <= 4, 300)) return;
  const c = [Math.floor(game.center[0]), Math.floor(game.center[1])];
  if (dist(me.cell, c) > 2.5) { if (goFor(me, game, avoid, (x, y) => dist([x, y], c) <= 2.5)) return; }
  const guard = t ? shotDir(game, me.cell, t.c) : -1;
  const look = t ? game.dirTo(me.cell[0], me.cell[1], t.c[0], t.c[1]) : (me.turret + 2) % 8;
  if (me.turret !== (guard >= 0 ? guard : look)) { me.aim(guard >= 0 ? guard : look); return; }
  me.wait(2);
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
