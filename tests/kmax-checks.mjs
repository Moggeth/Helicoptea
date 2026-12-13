import assert from 'node:assert/strict';
import * as THREE from 'three';
import { initPhysics } from '../src/sim/physics.js';
import { Sim } from '../src/sim/sim.js';
import { Autopilot } from '../src/sim/autopilot.js';
import { KMAX_PARTS } from '../src/sim/kmax.js';
import { buildKmax, buildTongs, cloneKmaxPart } from '../src/render/kmaxModel.js';
import { poseKmax } from '../src/render/kmaxView.js';
import { applyDamageLook } from '../src/render/crashFx.js';

await initPhysics();
const sim = new Sim({ aircraft: 'kmax', lite: true });
const idle = { pitch: 0, roll: 0, yaw: 0, collective: 0 };
function run(seconds, control = () => idle) {
  for (let i = 0; i < Math.round(seconds / sim.dt); i++) {
    sim.step(control());
    assert.ok(sim.heli, 'unexpected ' + sim.crashInfo?.reason);
  }
}
const ap = new Autopilot();
function fly(x, y, z, seconds) {
  ap.target.set(x, y, z);
  run(seconds, () => ap.update(sim.heli));
  console.log('aim', [x, y, z], 'arrived', sim.heli.pos.toArray().map(x => +x.toFixed(4)));
}
function place(x, y, z) {
  const h = sim.heli;
  h.body.setTranslation({ x, y, z }, true);
  h.body.setLinvel(new THREE.Vector3(), true);
  h.updateCached();
}
try {
  const h = sim.heli, s = sim.sugar;
  const m = buildKmax(), tongs = buildTongs();
  assert.equal(h.rotors.length, 2);
  assert.equal(s.cubes.length, 5);
  assert.equal(tongs.userData.gap, 0.038);
  tongs.userData.setGrip(1);
  assert.ok(Math.abs(tongs.userData.gap - 0.016) < 1e-6);
  const blades = KMAX_PARTS.filter(p => p.blade);
  let triangles = 0, meshes = 0;
  m.traverse(o => {
    if (!o.isMesh) return;
    meshes++;
    const g = o.geometry;
    triangles += (g.index || g.attributes.position).count / 3;
    for (const a of Object.values(g.attributes)) assert.ok(a.array.every(Number.isFinite));
  });
  console.log('K-MAX', meshes, 'meshes', triangles, 'triangles');
  for (const p of KMAX_PARTS) {
    const piece = cloneKmaxPart(m, p.name);
    assert.ok(piece.children.length && piece.userData.embers.length);
    piece.traverse(o => { if (o.isMesh) assert.ok(o.material.userData.disposeOwned); });
  }
  for (let i = 0; i < 72; i++) {
    h.rotorPhase = i * Math.PI / 36;
    poseKmax(m, h.rotorPhase);
    m.updateMatrixWorld();
    for (const p of blades) {
      const g = m.userData.parts[p.name], pose = h.bladePose(p);
      assert.ok(g.getWorldPosition(new THREE.Vector3()).distanceTo(pose.pos) < 1e-7);
      assert.ok(g.getWorldQuaternion(new THREE.Quaternion()).angleTo(pose.quat) < 1e-6);
    }
  }
  applyDamageLook(m, 'kmax', 1);
  assert.ok(!m.userData.parts.bladeL1.visible && m.userData.parts.bladeR0.visible);
  assert.ok(m.userData.rotors[0].userData.blurRings.every(r => !r.visible));
  console.log('PASS  rotor and breakup geometry through a complete revolution');

  run(0.5);
  assert.ok(h.grounded && !sim.toggleAttach());
  const top = s.cubes[4], start = top.track.currP.clone();
  assert.ok(start.y > 0.022);
  fly(h.pos.x, 0.37, h.pos.z, 2);
  fly(start.x, 0.37, start.z, 7);
  fly(start.x, 0.164, start.z, 2.5);
  assert.equal(s.candidate()?.def.id, 'sugar5');
  assert.ok(sim.toggleAttach());
  fly(start.x, 0.30, start.z, 1.8);
  assert.ok(h.load > 0.023 && top.track.currP.y > 0.13);
  const c = sim.cups[1];
  fly(c.x, 0.265, c.z, 4.5);
  assert.ok(s.held && sim.toggleAttach());
  run(1);
  assert.ok(c.sugar > 0 && c.sugar < 1 && top.melt > 0);
  run(4.5);
  assert.ok(Math.abs(c.sugar - 1) < 1e-6 && top.body.isEnabled() && top.melt === 0);
  assert.equal(sim.events.filter(e => e.type === 'sugarSplash').length, 1);
  console.log('PASS  fly from pad to pyramid, grab, deliver, splash, dissolve, refill');

  sim.resetSandbox(); run(0.4);
  place(start.x, 0.16, start.z);
  assert.ok(sim.toggleAttach());
  run(0.3, () => ({ ...idle, collective: 0.75 }));
  const before = s.held.body.linvel();
  assert.ok(sim.toggleAttach());
  assert.deepEqual(top.body.linvel(), before);
  run(0.7);
  assert.ok(top.track.currP.y > 0.022 && top.track.currP.y < 0.025);
  console.log('PASS  release keeps velocity and cube settles on the stack');

  sim.resetSandbox(); run(0.4);
  place(start.x, 0.16, start.z);
  assert.ok(sim.toggleAttach());
  sim.heli.body.setLinvel({ x: 0, y: 0.15, z: -1.65 }, true);
  run(0.25, () => ({ ...idle, pitch: 1 }));
  assert.ok(!s.held && sim.events.some(e => e.type === 'sugarDrop' && e.reason === 'slip'));
  console.log('PASS  hard manoeuvre loses grip');

  for (const action of ['switch', 'restart', 'crash', 'reset']) {
    sim.resetSandbox(); run(0.4);
    place(start.x, 0.16, start.z);
    assert.ok(sim.toggleAttach());
    if (action === 'switch') sim.setAircraft('micro');
    if (action === 'restart') sim.restartFlight();
    if (action === 'crash') sim.crash('impact', 2);
    if (action === 'reset') sim.resetSandbox();
    assert.ok(!s.held && !s.joint && c.sugar === 0);
    if (action === 'switch') sim.setAircraft('kmax');
  }
  console.log('PASS  grip cleanup on switch, restart, crash and reset');
} finally { sim.dispose(); }
