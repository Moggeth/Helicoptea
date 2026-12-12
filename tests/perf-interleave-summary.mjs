// Pool perf-interleave reports from the same two servers, allowing reversed URL order.
// The first file sets the comparison direction. Give every flight scenario equal weight.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
if (!files.length) files.push('test-results/perf/interleave.json');
let baseline, candidate;
const groups = new Map();
for (const file of files) {
  const { before, after, rows, errors } = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(errors, [], file);
  assert.ok(before && after && before !== after && rows.length, file);
  baseline ??= before;
  candidate ??= after;
  const reverse = before === candidate;
  assert.deepEqual(reverse ? [after, before] : [before, after], [baseline, candidate], file);
  for (const { aircraft, place, view, samples } of rows) {
    const key = [aircraft, place, view].join(' ');
    if (!groups.has(key)) groups.set(key, [[], []]);
    assert.equal(samples[0].length, 5, key);
    assert.equal(samples[1].length, 5, key);
    for (let i = 0; i < 2; i++) groups.get(key)[i].push(...samples[reverse ? 1 - i : i]);
  }
}

function median(values) {
  assert.ok(values.length && values.every(v => Number.isFinite(v) && v >= 0));
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return (values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2;
}

console.log(baseline, '→', candidate);
const metrics = ['wallMs', 'ms', 'calls', 'triangles'];
const label = ['Wall ms', 'Callback ms', 'Draw calls', 'Triangles'];
const ratios = metrics.map(() => []);
console.log('| Scenario | Blocks per build | ' + label.join(' | ') + ' |');
console.log('| --- | ---: | ---: | ---: | ---: | ---: |');
for (const [name, pair] of groups) {
  const results = metrics.map((metric, i) => {
    const [a, b] = pair.map(blocks => median(blocks.flatMap(block => block[metric])));
    assert.ok(a > 0, name);
    ratios[i].push(b / a);
    return a.toFixed(2) + ' → ' + b.toFixed(2);
  });
  console.log('| ' + [name, pair[0].length, ...results].join(' | ') + ' |');
}
console.log('| Median reduction | | ' + ratios.map(r => (100 * (1 - median(r))).toFixed(1) + '%').join(' | ') + ' |');
