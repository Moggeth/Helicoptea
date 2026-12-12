// Compare the packed static mesh builder with a Git revision. Run separately from browser benchmarks.
// node tests/perf-batch.mjs --baseline=667e10e
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import * as THREE from 'three';
import { Batcher, T } from '../src/render/batch.js';

const revision = process.argv.find(s => s.startsWith('--baseline='))?.slice(11) || '667e10e';
fs.mkdirSync('scratch', { recursive: true });
fs.mkdirSync('test-results/perf', { recursive: true });
const source = execFileSync('git', ['show', revision + ':src/render/batch.js']);
fs.writeFileSync('scratch/batch-before.mjs', source);
const { Batcher: Original } = await import('../scratch/batch-before.mjs');
const pieces = [
  new THREE.BoxGeometry(), new THREE.SphereGeometry(1, 12, 8),
  new THREE.IcosahedronGeometry(0.1, 1), new THREE.PlaneGeometry().deleteAttribute('normal').deleteAttribute('uv'),
];
pieces[0].setAttribute('shade', new THREE.BufferAttribute(Float32Array.from({ length: 24 }, (_, i) => i / 12), 1));
const mat = new THREE.MeshStandardMaterial();
const matrices = Array.from({ length: 200 }, (_, i) => T(i, 0, 1, i * 0.1, i, 0, 2, 0.4, 1.5));
const flags = [{ cast: false, rm: [0.3, 0.6] }, { receive: false }, { cast: false, rm: [1, 0] }, {}];
function make(Type, count) {
  const builder = new Type();
  for (let i = 0; i < count; i++) {
    builder.add(pieces[i % pieces.length], mat, i % 7 ? matrices[i % matrices.length] : null, 0xb0ffff, flags[(i >> 2) % flags.length]);
  }
  return builder.build(new THREE.Group());
}

const count = 6000, samples = { before: [], after: [] };
const ref = make(Original, count), candidate = make(Batcher, count);
assert.equal(candidate.length, ref.length);
for (let i = 0; i < ref.length; i++) {
  const a = ref[i], b = candidate[i];
  assert.equal(a.castShadow, b.castShadow);
  assert.equal(a.receiveShadow, b.receiveShadow);
  assert.deepEqual(a.geometry.index.array, b.geometry.index.array);
  for (const [key, attr] of Object.entries(a.geometry.attributes)) {
    assert.equal(attr.normalized, b.geometry.attributes[key].normalized);
    assert.deepEqual(attr.array, b.geometry.attributes[key].array);
  }
}
console.log('PASS  ' + count + ' static pieces match the baseline byte for byte');
for (let i = 0; i < 7; i++) {
  for (const key of i % 2 ? ['after', 'before'] : ['before', 'after']) {
    const start = performance.now();
    make(key === 'before' ? Original : Batcher, count);
    samples[key].push(performance.now() - start);
  }
}
const median = a => [...a].sort((x, y) => x - y)[3];
console.log({ beforeMs: median(samples.before), afterMs: median(samples.after) });
fs.writeFileSync('test-results/perf/batch-paired.json', JSON.stringify({ revision, count, samples }, null, 2));
