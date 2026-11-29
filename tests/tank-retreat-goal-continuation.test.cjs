const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {validate} = require('../tools/check-tank-trace.cjs');

const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/retreat-goal-continuation.json')));
const plain = value => value == null ? value : JSON.parse(JSON.stringify(value));
const api = () => new vm.Script(source + '\n({act,TankKit,recordRetreatGoal,peek:()=>retreatGoalMemory});').runInNewContext({});
const reverse = [{type:'turn',side:'right'},{type:'turn',side:'right'},{type:'go'}];

function invoke(kit, observation) {
  const out = plain(kit.act(structuredClone(observation)));
  validate(out, observation.first);
  return out;
}
function prepare(modify = () => {}) {
  const kit = api();
  for (let i = 0; i < 2; i++) {
    const o = structuredClone(fixture.observations[i]);
    if (i === 0) o.map = structuredClone(fixture.map);
    modify(o, i);
    invoke(kit, o);
  }
  assert.deepEqual(plain(kit.peek().goal), [14,14]);
  return kit;
}
function next() { return structuredClone(fixture.observations[2]); }
function destination(o, out) {
  let heading = o.me.hull;
  for (const c of out.commands) {
    if (c.type === 'turn') heading = (heading + (c.side === 'right' ? 1 : 3)) % 4;
    if (c.type === 'go') return o.me.cell.map((v,i) => v + [[0,-1],[1,0],[0,1],[-1,0]][heading][i]);
  }
  return null;
}

test('the recorded missing-rival window completes its two-step retreat', () => {
  const kit = prepare(), o = next(), out = invoke(kit, o);
  assert.deepEqual(out.commands, [{type:'go'}]);
  assert.deepEqual(destination(o,out), [14,14]);
  assert.equal(kit.peek().expires, 1033, 'A continued command does not extend the original deadline');
});

for (const [name,pickup,commands] of [
  ['a star north of the confirmed step', ['star',14.5,12.5], reverse],
  ['a star in the original retreat goal', ['star',14.5,14.5], [{type:'go'}]],
  ['a nearby repair north of the confirmed step', ['repair',14.5,12.5], reverse],
]) test(name + ' retains its pickup choice', () => {
  const kit = prepare(), o = next(); o.pickups.push(pickup);
  assert.deepEqual(invoke(kit,o).commands, commands);
  assert.equal(kit.peek(), null, 'The ordinary pickup move does not retain a retreat goal');
});

test('a new blast footprint at the goal ends continuation', () => {
  const kit = prepare(), o = next(); o.bombs.push([15.5,14.5,3,0]);
  const out = invoke(kit,o);
  assert.notDeepEqual(destination(o,out), [14,14]);
  assert.equal(kit.peek(), null);
});

test('a new wall prevents following the remembered goal', () => {
  const kit = prepare(), o = next(); o.map = structuredClone(fixture.map);
  const row = o.map[14].split(''); row[14] = 'b'; o.map[14] = row.join('');
  const out = invoke(kit,o);
  assert.notDeepEqual(destination(o,out), [14,14]);
  assert.equal(kit.peek(), null);
});

test('a newly visible triggering rival returns control to current observations', () => {
  const kit = prepare(), o = next();
  o.rivals.push(structuredClone(fixture.observations[1].rivals[0]));
  assert.deepEqual(invoke(kit,o).commands, [{type:'go'}]);
  assert.equal(kit.peek(), null);
});

test('a different visible close rival can veto the old exit', () => {
  const kit = prepare(), o = next();
  o.rivals.push({seat:2,x:14.5,y:15.5,cell:[14,15],moving:false,
    hull:0,turret:0,hp:3,effects:{}});
  assert.notDeepEqual(destination(o,invoke(kit,o)), [14,14]);
});

test('an unconfirmed or blocked first move does not activate the goal', () => {
  const kit = prepare(), o = next();
  Object.assign(o.me,{cell:[14,12],x:14.5,y:12.5,moving:false});
  assert.deepEqual(invoke(kit,o).commands, reverse);
  assert.equal(kit.peek(), null);
});

test('arrival at the goal ends retreat before the ordinary next objective', () => {
  const kit = prepare(), o = next();
  Object.assign(o.me,{cell:[14,14],x:14.5,y:14.5,moving:false});
  assert.deepEqual(invoke(kit,o).commands, reverse);
  assert.equal(kit.peek(), null);
});

test('a dead triggering rival cannot support continuation', () => {
  const kit = prepare(), o = next(), row = o.board.find(r => r[0] === 3);
  row[2] = 0; row[3] = 0;
  assert.deepEqual(invoke(kit,o).commands, reverse);
  assert.equal(kit.peek(), null);
});

test('the last valid rival-memory tick permits a stationary continuation', () => {
  const kit = prepare(), o = next(); o.tick = 1029;
  Object.assign(o.me,{x:14.5,y:13.5,moving:false,skillCd:79});
  assert.deepEqual(destination(o,invoke(kit,o)), [14,14]);
  assert.equal(kit.peek().expires, 1033);
});

test('a rival observation older than eight ticks restores the ordinary route', () => {
  const kit = prepare(), o = next(); o.tick = 1030;
  Object.assign(o.me,{x:14.5,y:13.5,moving:false,skillCd:78});
  assert.deepEqual(invoke(kit,o).commands, reverse);
  assert.equal(kit.peek(), null);
});

test('HP recovery releases the old low-health exit', () => {
  const kit = prepare(), o = next(); o.me.hp = 2;
  assert.deepEqual(invoke(kit,o).commands, reverse);
  assert.equal(kit.peek(), null);
});

test('a shield becoming ready during the issued move releases the old goal', () => {
  const kit = prepare((o,i) => { o.me.skillCd = i === 0 ? 8 : 5; }), o = next();
  o.me.skillCd = 0;
  invoke(kit,o);
  assert.equal(kit.peek(), null);
});

test('a new game clears all prior retreat-goal state', () => {
  const kit = prepare(), o = structuredClone(fixture.new_game_observation);
  assert(o.first); invoke(kit,o);
  assert.equal(kit.peek(), null);
});

test('a canceled body suffix cannot seed a phantom exit', () => {
  const kit = api(), first = structuredClone(fixture.observations[0]);
  first.map = fixture.map; invoke(kit,first);
  const seed = structuredClone(fixture.observations[1]);
  kit.TankKit.step(seed,(me,rivals,game) => {
    game.retreatGoalIntent = {dir:2,steps:2,goal:[14,14],retreating:true};
    kit.recordRetreatGoal(me,rivals,game,{commands:[{type:'aim',dir:2}],speech:[]});
  });
  assert.equal(kit.peek(), null);
  assert.deepEqual(invoke(kit,next()).commands, reverse);
});

test('a tactical move in another direction cannot record the proposed goal', () => {
  const kit = api(), first = structuredClone(fixture.observations[0]);
  first.map = fixture.map; invoke(kit,first);
  kit.TankKit.step(structuredClone(fixture.observations[1]),(me,rivals,game) => {
    game.retreatGoalIntent = {dir:2,steps:2,goal:[14,14],retreating:true};
    kit.recordRetreatGoal(me,rivals,game,{commands:[{type:'turn',side:'right'},{type:'go'}],speech:[]});
  });
  assert.equal(kit.peek(), null);
});
