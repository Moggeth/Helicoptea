import assert from 'node:assert/strict';
import { Quaternion, Euler, Vector3 } from 'three';
import { RAPIER, initPhysics, GROUPS } from '../src/sim/physics.js';
import { Sim } from '../src/sim/sim.js';
import { Flow } from '../src/game/flow.js';
import { AIRCRAFT_IDS } from '../src/sim/aircraft.js';
import { PAD } from '../src/sim/layout.js';

await initPhysics();
const sim = new Sim();
const flow = new Flow(sim, {});
const ctl = { pitch: 0, roll: 0, yaw: 0, collective: 0 };
const tick = n => { while (n--) sim.step(ctl); };
function place(x, y, z) {
  const h = sim.heli;
  h.body.setTranslation({ x, y, z }, true);
  h.body.setLinvel(new Vector3(), true);
  h.body.setAngvel(new Vector3(), true);
  h.body.setRotation(new Quaternion(), true);
  h.updateCached();
  h.grounded = false;
  h.rotorSpeed = 1;
}
const counts = () => [sim.world.bodies.len(), sim.world.colliders.len(), sim.colliderInfo.size, sim.world.impulseJoints.len()];
try {
  tick(100);
  for (const id of ['chinook', 'skycrane', 'kmax', 'micro']) {
    assert.ok(sim.setAircraft(id));
    tick(60);
    assert.ok(sim.heli.grounded && Math.abs(sim.heli.pos.y - PAD.height - sim.heli.def.gearDrop) < 0.002);
  }
  console.log('PASS  landed swaps put wheels on the same pad');

  place(-0.31, 0.49, 0.18);
  const q = new Quaternion().setFromEuler(new Euler(0.07, 1.1, 0.05));
  const v = new Vector3(0.11, 0.06, 0.04), spin = new Vector3(0, 0.27, 0.01);
  sim.heli.body.setRotation(q, true);
  sim.heli.body.setLinvel(v, true);
  sim.heli.body.setAngvel(spin, true);
  sim.assist = false;
  sim.cups[2].brew = 0.31;
  sim.drainEvents();
  const start = sim.time;
  for (const id of ['chinook', 'skycrane', 'kmax', 'micro']) {
    const pos = sim.heli.pos.clone(), n = sim.heliId;
    assert.ok(sim.setAircraft(id));
    const h = sim.heli;
    assert.ok(h.pos.distanceTo(pos) < 1e-6 && Math.abs(h.quat.dot(q)) > 0.99999);
    assert.ok(h.vel.distanceTo(v) < 1e-6 && spin.distanceTo(h.body.angvel()) < 1e-6);
    assert.ok(h.track.prevP.equals(h.pos) && h.track.prevQ.equals(h.quat));
    assert.ok(h.thrust > 0 && !h.grounded && sim.heliId === n + 1);
    assert.ok(sim.time === start && sim.cups[2].brew === 0.31 && !sim.assist);
  }
  assert.ok(!sim.events.some(e => e.type === 'restart'));
  console.log('PASS  no teleport, replay interpolation jump, time reset or loss of momentum');

  sim.assist = true;
  place(-0.31, 0.49, 0.18);
  for (const id of ['skycrane', 'chinook', 'kmax', 'micro']) {
    const p = sim.heli.pos.clone();
    assert.ok(sim.setAircraft(id));
    tick(150);
    assert.ok(sim.heli.pos.distanceTo(p) < 0.012, id + ' hover moved ' + sim.heli.pos.distanceTo(p));
  }
  console.log('PASS  no idle-thrust drop during assisted hover');

  sim.setAircraft('skycrane');
  const tk = sim.heli.tank;
  Object.assign(tk, { ...sim.milk.take(sim.milk.bowl, 22e-6), doors: 1, salvo: true });
  const total = sim.milk.totalMilk(), vol = tk.vol;
  assert.ok(vol > 0);
  sim.setAircraft('micro');
  assert.ok(Math.abs(sim.milk.totalMilk() - total) < 1e-10);
  sim.setAircraft('skycrane');
  assert.equal(sim.heli.tank.vol, vol);
  assert.equal(sim.heli.tank.doors, 0);
  assert.equal(sim.heli.tank.salvo, false);
  const height = sim.heli.pos.y;
  tick(100);
  assert.ok(Math.abs(sim.heli.pos.y - height) < 0.013);
  assert.ok(Math.abs(sim.milk.totalMilk() - total) < 1e-10);
  sim.setAircraft('micro');
  sim.resetSandbox();
  assert.ok(!sim.milk.parkedTank);
  console.log('PASS  milk is conserved on return with doors closed and cleared on sandbox reset');

  tick(80);
  const cube = sim.sugar.cubes[4].track.currP;
  for (const [from, to, p, lift] of [
    ['micro', 'kmax', cube, 0.14],
    ['kmax', 'micro', sim.pegs[1].tip, 0.07],
    ['kmax', 'micro', sim.milk.bucket.attach.peg.tip, 0.065],
    ['micro', 'skycrane', sim.milk.bowl, 0.18],
    ['micro', 'chinook', sim.biscuits.pegs[1].tip, 0.06],
  ]) {
    if (sim.aircraft !== from) sim.setAircraft(from, { restart: true });
    place(p.x, (p.y || 0) + lift, p.z);
    assert.equal(flow.switchOffer()?.id, to);
    flow.quiet = true;
    assert.equal(flow.switchOffer(), null);
    flow.quiet = false;
    assert.ok(sim.setAircraft(to));
    assert.equal(flow.switchOffer(), null);
    if (to !== 'skycrane') assert.ok(sim.sugar.candidate() || sim.attachCandidate());
  }
  console.log('PASS  sugar, tea, bucket, milk and biscuit shortcuts leave pickup to the player');

  sim.setAircraft('micro', { restart: true });
  place(PAD.x, 0.4, PAD.z);
  const bag = sim.pegs[1].bag;
  sim.detachBag(bag, true);
  bag.body.setTranslation({ x: PAD.x, y: 0.19, z: PAD.z }, true);
  sim.attachBag(bag, { kind: 'heli', heli: sim.heli });
  const original = sim.heli, joint = bag.attach.joint;
  const wall = sim.world.createCollider(RAPIER.ColliderDesc.cuboid(0.12, 0.1, 0.01)
    .setTranslation(PAD.x, 0.45, PAD.z - 0.145).setCollisionGroups(GROUPS.world));
  const before = counts();
  assert.equal(sim.setAircraft('chinook'), false);
  assert.equal(sim.heli, original);
  assert.equal(bag.attach.joint, joint);
  assert.deepEqual(counts(), before);
  sim.world.removeCollider(wall, false);
  assert.ok(sim.setAircraft('chinook'));
  assert.equal(bag.attach.heli, sim.heli);
  assert.equal(bag.attach.hook, 1);
  tick(45);
  assert.ok(sim.setAircraft('micro'));
  assert.equal(bag.attach.hook, 0);
  assert.equal(bag.attach.heli, sim.heli);
  assert.ok(sim.setAircraft('chinook'));
  const bucket = sim.milk.bucket;
  sim.detachBag(bucket, true);
  sim.attachBag(bucket, { kind: 'heli', heli: sim.heli, hook: 0 });
  assert.equal(sim.switchLoad('micro').drop, 1);
  assert.equal(sim.switchLoad('kmax').drop, 2);
  assert.ok(sim.setAircraft('micro'));
  assert.equal(bucket.attach.heli, sim.heli);
  assert.equal(bag.attach, null);
  sim.detachBag(bucket, true);
  console.log('PASS  blocked swap keeps original joints and cargo, valid swaps transfer the load');

  const baseline = counts();
  for (let n = 0; n < 8; n++) {
    for (const id of [...AIRCRAFT_IDS.slice(1), 'micro']) assert.ok(sim.setAircraft(id));
    assert.deepEqual(counts(), baseline);
  }
  sim.crash('impact', 2);
  assert.ok(sim.setAircraft('kmax'));
  assert.ok(sim.heli.grounded && sim.heli.pos.y < 0.06);
  console.log('PASS  repeated swaps release colliders and hose joints, crash recovery uses the pad');
} finally { sim.dispose(); }
