import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { LiquidWash } from '../src/render/rotorwash.js';
import { TeaSurface } from '../src/render/water.js';
import { clearWater, registerWater } from '../src/render/openWater.js';

const step = 1 / 120;
function wash(lite = false) {
  return new LiquidWash({
    quality: { particles: lite ? 220 : 520, steam: lite ? .4 : 1, lite, name: lite ? 'low' : 'high' },
    time: 1, scene: new THREE.Scene(),
    sim: { air: { wakes: [], sample: (x, y, z, v) => v.set(0, 0, 0) } },
  });
}
const drop = (p, v) => ({ p, v, life: .7, size0: .003, col0: [.5, .3, .2], grav: 9.81, kind: 1 });

test('a late launch starts at the surface even in a long frame', () => {
  const { pool } = wash();
  pool.emit({ ...drop([0, .1, 0], [1, .5, 0]), delay: .039 });
  pool.update(.04);
  assert.ok(Math.abs(pool.age[0] - .001) < 1e-6);
  assert.ok(Math.abs(pool.p[0] - .001) < 1e-6);
  assert.ok(pool.p[1] > .1 && pool.c[3] > .9);
});

test('an impact survives pool compaction, fans out, spreads and dries', () => {
  const l = wash(), { pool, spots } = l;
  pool.emit(drop([.1, .004, .25], [.75, -1, 0]));
  pool.emit(drop([0, .3, .25], [0, 0, 0]));
  l.update(step);
  assert.equal(l.stats.crowns, 1);
  assert.equal(pool.count, 5);
  assert.equal(pool.points.geometry.drawRange.count, 5);
  for (const a of pool.uploads) assert.deepEqual(a.updateRanges, [{start: 0, count: 5 * a.itemSize}]);
  assert.ok(pool.age[0] > 0);
  for (let i = 1; i < pool.count; i++) {
    assert.equal(pool.age[i], 0);
    assert.ok(pool.c[i*4 + 3] > .8 && pool.s[i] > 0 && pool.v[i*3+1] > 0);
  }
  assert.equal(spots.count, 1);
  const p = spots.items[0], first = p.r;
  assert.ok(p.aspect > 1 && p.dx === 1 && first < p.target * .5);
  const shape = spots.mesh.geometry.attributes.shape;
  const width = shape.getZ(0);
  assert.ok(width > shape.getW(0));
  l.update(step);
  assert.ok(pool.p[4] > p.y + .001 && pool.age[1] > 0);
  for (let i = 0; i < 20; i++) l.update(step);
  assert.ok(p.r > 2 * first && p.r <= p.target);
  assert.ok(shape.getZ(0) > 2 * width);
  assert.equal(l.stats.crowns, 1, 'no recursive crowns');
  const before = p.r;
  l.onLand(p.x, p.y, p.z, .003, 1, 0, 0, .5, .3, .2);
  assert.equal(spots.count, 1);
  assert.equal(p.r, before);
  spots.update(.04);
  assert.ok(p.r > before);
  spots.update(25);
  assert.equal(spots.mesh.geometry.instanceCount, 0);
  const version = spots.attrs[0].version;
  spots.update(.05);
  assert.equal(spots.attrs[0].version, version);
});

test('the moving surface catches drops and only a high jet clears the lip', () => {
  const l = wash();
  const c = { x: -.005, z: -.005, rIn: .04, waterY: .074, topY: .096, brew: 0 };
  const s = l.add(new TeaSurface(c, new THREE.Vector3(1, 2, 3)));
  s.field.h.fill(.002);
  assert.ok(Math.abs(l.floorFn(.005, .005) - .076) < 1e-7);
  l.pool.emit(drop([.033, .078, 0], [.9, .25, 0]));
  l.pool.emit(drop([.033, .078, 0], [.9, 1.1, 0]));
  l.update(step);
  assert.ok(l.pool.p[0] < .035 && l.pool.p[3] < .035);
  for (let i = 0; i < 10; i++) l.update(step);
  assert.equal(l.stats.landedInLiquid, 1);
  assert.ok(s.field.v.some(v => v < 0));
  assert.ok(l.pool.p[0] > .04 && l.pool.p[1] > c.topY);
  assert.equal(l.spots.count, 0);
  l.clear();
  assert.equal(l.pool.count, 0);
  assert.ok(!s.field.live && s.ripples.every(r => r.z < 0));
});

test('open water launches visible outward spray and catches it with expanding, fading rings', () => {
  const random = Math.random;
  let seed = 947;
  Math.random = () => ((seed = 1664525 * seed + 1013904223 >>> 0) / 4294967296);
  const geo = new THREE.PlaneGeometry(3, 3).rotateX(-Math.PI/2);
  registerWater(geo);
  try {
    const l = wash(true), w = l.open;
    w.place(0, 0, 0);
    w.forcing.push({ x: 0, z: 0, foot: .12, ring: .03, a: .04, depth: .004,
      I: 1, vg: 3, nb: 2, omega: 40, phase: 0, tx: 0, tz: 0 });
    for (let i = 0; i < 6; i++) l.update(step);
    const p = l.pool;
    let airborne = 0;
    for (let i = 0; i < p.count; i++) {
      const k = i*3;
      if (p.kind[i] && p.p[k+1] > .001 && p.p[k]*p.v[k] + p.p[k+2]*p.v[k+2] > 0 && p.c[i*4+3] > .5) airborne++;
    }
    assert.ok(airborne > 0);
    l.ringBudget = 1;
    l.onLand(.2, 0, .2, .003, 1, .2, .3, .8, .9, .9);
    const ring = l.spots.items[l.spots.count - 1];
    assert.ok(ring.ring && !l.stats.spots);
    const first = ring.r;
    l.spots.update(.1);
    assert.ok(ring.r > first);
    l.spots.update(.3);
    assert.equal(l.spots.count, 0);
    for (let i = 0; i < 180; i++) l.update(1/30);
    assert.ok(p.count <= p.max && l.spots.count <= l.spots.max);
    assert.equal(l.stats.spots, 0);
    l.clear();
    assert.equal(l.spots.mesh.geometry.instanceCount, 0);
    assert.equal(w.on, 0);
  } finally {
    Math.random = random;
    clearWater();
    geo.dispose();
  }
});
