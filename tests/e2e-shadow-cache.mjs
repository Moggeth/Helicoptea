// Exercise the real r169 shadow map on a frozen scene, including the transition back to hovering.
import { chromium, startupTimeout } from '../tools/browser-safety.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:4199/';
const executablePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find(fs.existsSync);
const browser = await chromium.launch({ executablePath, headless: true, args: ['--ignore-gpu-blocklist', '--use-angle=d3d11'] });
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(base + '?quality=low&record=0&dynres=0');
  await page.waitForSelector('#start-btn:not(.hidden)', { timeout: startupTimeout(90000) });
  const result = await page.evaluate(() => {
    const { renderer: r, shadowCache: cache, post, matrices } = window.__helicoptea;
    const sun = cache.light, sm = r.shadowMap;
    matrices.update();
    // Advance stillness classification without spending 240 frames on software WebGL.
    for (let i = 0; i < 245; i++) cache.classify();
    cache.valid = false;
    const draw = () => {
      sm.needsUpdate = true;
      post.render(); // Three's shadow shaders depend on the enclosing scene render state.
    };
    const read = () => {
      const target = sun.shadow.map;
      const pixels = new Uint8Array(target.width * target.height * 4);
      r.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels);
      return pixels;
    };
    draw();
    draw();
    const start = cache.stats.copies;
    for (let i = 0; i < 10; i++) {
      sun.position.x += 0.02;
      sun.target.position.x += 0.02;
      draw();
    }
    const movingCopies = cache.stats.copies - start;
    const reference = read();
    draw();
    const rebuilt = read();
    draw();
    const reused = read();
    const differences = pixels => pixels.reduce((n, value, i) => n + (value !== reference[i]), 0);
    return { movingCopies, stationaryCopies: cache.stats.copies - start - movingCopies,
      nonempty: reference.some(x => x !== 255), rebuildDiff: differences(rebuilt),
      reuseDiff: differences(reused), gl: r.getContext().getError() };
  });
  console.log(result);
  assert.deepEqual(errors, []);
  assert.equal(result.gl, 0);
  assert.equal(result.movingCopies, 0);
  assert.equal(result.stationaryCopies, 2);
  console.log('PASS  no copies during motion and one per stationary frame');
  assert.ok(result.nonempty);
  assert.equal(result.rebuildDiff, 0);
  assert.equal(result.reuseDiff, 0);
  console.log('PASS  rebuilt and reused shadow pixels match a direct pass');
} finally {
  await browser.close();
}
