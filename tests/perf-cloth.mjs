// Run separately from browser measurements. Compare both simulation and displayed positions to Git.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { TableCloth } from '../src/render/cloth.js';

const revision = process.argv.find(s => s.startsWith('--baseline='))?.slice(11) || '667e10e';
const ref = execFileSync('git', ['show', revision + ':src/render/cloth.js'], { encoding: 'utf8' });
fs.mkdirSync('scratch', { recursive: true });
fs.mkdirSync('test-results/perf', { recursive: true });
fs.writeFileSync('scratch/cloth-before.mjs', ref.replace('../sim/layout.js', '../src/sim/layout.js'));
const { TableCloth: Before } = await import('../scratch/cloth-before.mjs');
const sim = {
  heli: { type: 'micro', pos: { x: 0.2, y: 0.049, z: 0.1 } },
  bags: Array.from({ length: 6 }, (_, i) => ({ pos: { x: -0.6 + i * 0.04, y: i ? 0.12 : 0.029, z: 0.1 } })),
  air: {
    energy: 4, wakes: [{ active: true, vg: 2, hit: { x: 0.15, z: 0.08 } }],
    sample(x, y, z, v) { v.set(x * 2, y * 0.5, z * 3); },
    sampleSurface(x, z, v) { v.x = x; v.z = z; },
  },
};
const scene = { add() {} }, samples = {};
for (const name of ['high', 'low']) {
  const make = Type => new Type(scene, { name }, null);
  const a = make(Before), b = make(TableCloth);
  for (let i = 0; i < 240; i++) {
    sim.heli.pos.x = Math.sin(i * 0.04) * 0.3;
    const dt = i % 5 === 0 ? 1 / 45 : 1 / 120;
    a.update(dt, sim);
    b.update(dt, sim);
    assert.deepEqual(a.p, b.p);
    assert.deepEqual(a.posAttr.array, b.posAttr.array);
    assert.deepEqual(a.nrm, b.nrm);
  }
  console.log('PASS  ' + name + ' positions and normals match over 240 variable frame intervals');
  const data = samples[name] = { before: [], after: [] };
  for (let i = 0; i < 7; i++) {
    for (const key of i % 2 ? ['after', 'before'] : ['before', 'after']) {
      const cloth = make(key === 'before' ? Before : TableCloth);
      const start = performance.now();
      for (let j = 0; j < 240; j++) cloth.update(1 / 120, sim);
      data[key].push((performance.now() - start) / 240);
    }
  }
  const median = v => [...v].sort((x, y) => x - y)[3];
  console.log(name, { beforeMs: median(data.before), afterMs: median(data.after) });
}
fs.writeFileSync('test-results/perf/cloth-paired.json', JSON.stringify({ revision, samples }, null, 2));
