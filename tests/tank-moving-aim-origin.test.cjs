const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '../agents/tank/agent.js'), 'utf8');
const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/moving-aim-origin.json'), 'utf8'));

for (const fixture of fixtures) {
  test(`include the recorded moving-rival muzzle facing ${fixture.rival.hull} at ${fixture.phase}`, () => {
    const api = new vm.Script(source + '\n({aimRays})').runInNewContext({});
    const game = {tile: (x, y) => fixture.map[y]?.[x] ?? 's'};
    const rays = api.aimRays(game, [structuredClone(fixture.rival)]);
    const [x, y] = fixture.expected_muzzle;
    assert.deepEqual([fixture.actual_shot.event.x, fixture.actual_shot.event.y], [x, y]);
    assert(rays.some(ray => ray.x === x && ray.y === y && ray.delay <= fixture.relative_tick));
    // Every possible firing position is a completed cell center, including
    // when the reported rival cell has changed halfway through its move.
    assert(rays.every(ray => Number.isInteger(ray.x - 0.5) && Number.isInteger(ray.y - 0.5)));
  });
}

test('waiting preserves the immediate head-on interception in both historical windows', () => {
  const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/intercept-contact-phase.json'), 'utf8'));
  for (const f of cases.filter(f => /^(369cf9c7|96e1ea95)/.test(f.job))) {
    const out = new vm.Script(source + '\nact').runInNewContext({})(structuredClone(f.observation));
    assert.deepEqual(JSON.parse(JSON.stringify(out.commands)), [{type: 'fire'}]);
    const me = f.observation.me, incoming = f.observation.shells[0];
    assert.equal(me.turret, 6);
    assert.equal(incoming[2], 2);
    assert.equal(me.x - 0.5, incoming[0] + 0.5);
    assert.equal(me.y, incoming[1]);
    assert.equal(me.fireCd, 0);
    assert(me.ammo > 0);
  }
});
