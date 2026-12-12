import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Batcher } from '../src/render/batch.js';

test('static pieces snapshot reusable inputs and preserve transformed normals, shade, and flags', () => {
  const source = new THREE.PlaneGeometry().deleteAttribute('normal').deleteAttribute('uv');
  source.setAttribute('shade', new THREE.Float32BufferAttribute([1, 0, 0.5, 1.5], 1));
  const mat = new THREE.MeshStandardMaterial();
  const matrix = new THREE.Matrix4().makeRotationX(Math.PI / 2);
  const options = { cast: false, rm: [0.6, 0.4] };
  const batch = new Batcher().add(source, mat, matrix, 0xffffff, options);
  matrix.identity();
  source.translate(4, 0, 0);
  batch.add(source, mat, matrix, 0xff0000, options);
  batch.add(source.toNonIndexed(), mat, matrix);
  const parent = new THREE.Group(), [first, second] = batch.build(parent);
  assert.equal(parent.children.length, 2);
  assert.equal(first.castShadow, false);
  assert.equal(second.castShadow, true);
  assert.equal(mat.vertexColors, false);
  assert.equal(first.material.vertexColors, true);
  const a = first.geometry.attributes;
  assert.equal(a.position.getX(0), -0.5);
  assert.equal(a.position.getX(4), 3.5);
  assert.equal(a.normal.getY(0), -1);
  assert.equal(a.normal.getZ(4), 1);
  assert.equal(a.color.getY(1), 0);
  assert.equal(a.color.getZ(3), 1);
  assert.equal(a.color.getY(4), 0);
  assert.deepEqual([...a.rm.array.slice(0, 2)], [153, 102]);
  assert.ok(a.uv.array.every(x => x === 0));
  assert.deepEqual([...second.geometry.index.array], [0, 1, 2, 3, 4, 5]);
  assert.equal(batch.build(parent).length, 0);
});

test('large groups promote indices before primitive restart can consume a vertex', () => {
  const batch = new Batcher(), mat = new THREE.MeshBasicMaterial(), plane = new THREE.PlaneGeometry();
  for (let i = 0; i < 16384; i++) batch.add(plane, mat);
  const [mesh] = batch.build(new THREE.Group());
  assert.ok(mesh.geometry.index.array instanceof Uint32Array);
  assert.ok(mesh.geometry.index.array.includes(65535));
});
