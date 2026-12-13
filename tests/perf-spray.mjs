// Compare the full liquid update against the pre-spray build without a GPU.
// Run at the repo root, separately from game and browser benchmarks.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import * as THREE from 'three';
import { CUPS } from '../src/sim/layout.js';
import { AirField } from '../src/sim/air.js';

const baseline = 'e827241';
const frames = 450, results = [];
fs.mkdirSync('scratch/wash-before-src', { recursive: true });
fs.mkdirSync('test-results/perf', { recursive: true });
for (const file of ['openWater', 'rippleField', 'water', 'particles', 'rotorwash']) {
  const source = execFileSync('git', ['show', baseline + ':src/render/' + file + '.js'], { encoding: 'utf8' });
  // Only the old wet-spot material needs a canvas, at construction time.
  fs.writeFileSync('scratch/wash-before-src/' + file + '.js', source
    .replace("import { radialTexture } from './textures.js';", 'const radialTexture = () => null;')
    .replaceAll('../sim/', '../../src/sim/'));
}

async function scenario(path, mode, hz) {
  const { LiquidWash } = await import(path + '/rotorwash.js');
  const { TeaSurface, setLiquidEnvironment } = await import(path + '/water.js');
  const { registerWater, clearWater } = await import(path + '/openWater.js');
  const pond = mode === 'pond';
  clearWater();
  registerWater(new THREE.PlaneGeometry(4, 4).rotateX(-Math.PI / 2).translate(-9, -.89, -39));
  const quality = mode === 'phone'
    ? { name: 'medium', particles: 360, steam: .7, lite: true }
    : { name: 'high', particles: 520, steam: 1 };
  setLiquidEnvironment(null, quality);
  const air = new AirField({}), view = { scene: new THREE.Scene(), sim: { air }, quality, time: 0 };
  const l = new LiquidWash(view);
  const cups = CUPS.map(c => l.add(new TeaSurface({
    ...c, topY: c.baseY + c.height, waterY: c.baseY + c.water, brew: 0,
  }, new THREE.Vector3(1, 3, 5))));
  const w = air.wake;
  w.hub.set(pond ? -9 : .14, pond ? -.71 : .21, pond ? -39 : -.13);
  Object.assign(w, { active: true, vi: 1.75, len: .23, radius: .1 });
  return () => {
    let seed = 5000, start, count = 0;
    Math.random = () => ((seed = 1664525 * seed + 1013904223 >>> 0) / 4294967296);
    for (let i = -120; i < frames; i++) {
      if (i === 0) start = performance.now();
      w.hub.x = (pond ? -9 : .14) + .002 * Math.sin(i / 25);
      view.time += 1 / hz;
      l.couple();
      if (!pond) for (const s of cups) s.update(view.time, 1 / hz);
      l.update(1 / hz);
      if (i >= 0) count += l.pool.count;
    }
    const ms = (performance.now() - start) / frames;
    assert.ok(l.stats.coupled && count && (pond ? l.stats.openSpray : l.stats.spray));
    return { ms, particles: count / frames };
  };
}

const original = Math.random;
for (const [mode, hz] of [['phone', 30], ['mug', 120], ['pond', 120]]) {
  const before = await scenario('../scratch/wash-before-src', mode, hz);
  const after = await scenario('../src/render', mode, hz);
  const samples = { before: [], after: [] };
  for (let round = 0; round < 7; round++) {
    for (const run of round % 2 ? [after, before] : [before, after]) {
      samples[run === before ? 'before' : 'after'].push(run());
    }
  }
  Math.random = original;
  const median = a => a.map(r => r.ms).sort((x, y) => x - y)[3];
  const beforeMs = median(samples.before), afterMs = median(samples.after);
  console.log(mode, hz, 'Hz', beforeMs.toFixed(4), '->', afterMs.toFixed(4), 'ms/frame');
  results.push({ mode, hz, beforeMs, afterMs, samples });
}
fs.writeFileSync('test-results/perf/spray.json', JSON.stringify({ baseline, frames, results }, null, 2));
