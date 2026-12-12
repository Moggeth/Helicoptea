import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { GrassOccupancy, grassTiles } from '../src/render/grassTiles.js';
function mask() { const data = new Uint8Array(16 * 16 * 4); data[(8 * 16 + 8) * 4] = 255; return { texture: new THREE.DataTexture(data, 16, 16), rect: new THREE.Vector4(-8, -8, 16, 16) }; }
test('grass occupancy conservatively includes filter edges, excludes empty regions', () => {
 const o = new GrassOccupancy(mask());
 assert.equal(o.intersects(-0.5, -0.5, 0, 0), true);
 assert.equal(o.intersects(-7, -7, -5, -5), false);
 assert.equal(o.intersects(20, 20, 21, 21), false);
 assert.equal(o.intersects(-20, -20, 20, 20), true);
});

function makeLayer(texture, near = false) {
  const mat = new THREE.MeshLambertMaterial();
  mat.userData.u = {
    uWin: { value: new THREE.Vector4(-65, -64, 0.1, 0) },
    uBlade: { value: new THREE.Vector4(0.01, 0.03, 0.26, +near) },
    uFade: { value: new THREE.Vector4(0.45, 0.97, 0, 0) },
    uGroundY: { value: -1 }, uHeightScale: { value: 4 },
  };
  return grassTiles(new THREE.PlaneGeometry(), mat, 130, 129, texture, { tuft: 3 });
}

function cells(layer) {
  const g = layer.children[0].geometry, a = g.attributes.aBlock;
  const side = Math.sqrt(a.meshPerAttribute);
  const out = new Set();
  for (let i = 0; i < g.instanceCount; i++) {
    const k = Math.floor(i / a.meshPerAttribute), local = i % a.meshPerAttribute;
    const x = a.getX(k) + local % side, z = a.getY(k) + Math.floor(local / side);
    if (x < 130 && z < 129) out.add(z * 130 + x);
  }
  return out;
}

const all = { intersectsBox: () => true };
test('one draw covers every cell, including partial blocks, and skips unchanged uploads', () => {
  const m = mask();
  m.texture.image.data.fill(255);
  const layer = makeLayer(m);
  layer.select(all);
  assert.equal(layer.children.length, 1);
  assert.equal(cells(layer).size, 130 * 129);
  const a = layer.children[0].geometry.attributes.aBlock, version = a.version;
  layer.select(all);
  assert.equal(a.version, version);
  layer.material.userData.u.uWin.value.x = 200;
  layer.select(all);
  assert.equal(cells(layer).size, 0);
  layer.material.userData.u.uWin.value.x = -65;
  layer.select(all);
  assert.equal(cells(layer).size, 130 * 129);
});

test('each camera sees every potentially contributing tuft, with mask height and bend padding', () => {
  const m = mask();
  m.texture.image.data.fill(255);
  const layer = makeLayer(m, true);
  for (const cx of [-5, 4, 0, -5]) {
    const box = new THREE.Box3(new THREE.Vector3(cx - 1, 3.2, -3), new THREE.Vector3(cx + 1, 3.4, 4));
    layer.select({ intersectsBox: b => b.intersectsBox(box) });
    const visible = cells(layer);
    assert.ok(visible.size < 130 * 129 / 2);
    for (let z = 0; z < 129; z++) for (let x = 0; x < 130; x++) {
      for (let b = 0; b < 3; b++) {
        const px = x + b * 0.4131 + 0.9, pz = z + b * 0.7593 + 0.8;
        if (Math.hypot(px - 65, pz - 64.5) > 0.97 * 64.5) continue;
        const tip = new THREE.Vector3((px - 65) / 10 + 0.25, 3.25, (pz - 64) / 10);
        if (box.containsPoint(tip)) assert.ok(visible.has(z * 130 + x));
      }
    }
  }
  layer.select({ intersectsBox: b => b.max.y < 2 || b.min.y < 2 });
  assert.equal(cells(layer).size, 0);
});

test('sparse masks reject empty blocks without missing bilinear taps', () => {
  const layer = makeLayer(mask());
  layer.select(all);
  const visible = cells(layer);
  assert.ok(visible.size < 130 * 129 / 3);
  for (let x = 59; x <= 79; x++) for (let z = 57; z <= 78; z++) assert.ok(visible.has(z * 130 + x));
});
