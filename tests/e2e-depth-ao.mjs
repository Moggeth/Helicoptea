import { chromium, startupTimeout } from '../tools/browser-safety.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:4199/';
const executablePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find(fs.existsSync);
const browser = await chromium.launch({ executablePath, headless: true, args: ['--ignore-gpu-blocklist', '--use-angle=d3d11'] });
const errors = [], out = 'test-results/depth-ao';
fs.mkdirSync(out, { recursive: true });
try {
  for (const depth of [1, 0]) {
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(() => {
      let seed = 17;
      Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    });
    await page.goto(base + '?quality=high&record=0&dynres=0&depthAO=' + depth);
    await page.waitForSelector('#start-btn:not(.hidden)', { timeout: startupTimeout(90000) });
    await page.evaluate(() => {
      const f = window.__helicoptea.freeCam;
      f.on = true;
      f.pos.set(0.6, 0.55, 0.8);
      f.look.set(0, 0.1, 0);
    });
    for (const [width, height] of [[960, 540], [641, 479]]) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(w => {
        const { post, renderer } = window.__helicoptea;
        return innerWidth === w && post.target.width === Math.floor(w * renderer.getPixelRatio());
      }, width);
      await page.waitForTimeout(500);
      // Render a single frozen scene. Only the composited AO intensity changes between readbacks.
      const result = await page.evaluate(() => {
        const { post, renderer: r } = window.__helicoptea;
        const gl = r.getContext(), { width, height } = post.target;
        const pixels = () => {
          const a = new Uint8Array(width * height * 4);
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, a);
          return a;
        };
        r.info.reset();
        post.render();
        const lit = pixels(), calls = r.info.render.calls;
        const intensity = post.output.material.uniforms.intensity;
        intensity.value = 0;
        post.output.render(r);
        const plain = pixels();
        intensity.value = 1;
        post.output.render(r);
        let darkened = 0, diff = 0;
        for (let i = 0; i < lit.length; i += 4) {
          const delta = plain[i] - lit[i];
          if (delta > 2) darkened++;
          diff += delta;
        }
        return { calls, depth: post.depthAO, darkened: darkened / (width * height),
          mean: diff / (width * height), error: gl.getError(), png: r.domElement.toDataURL() };
      });
      const { png, ...stats } = result;
      console.log(stats);
      fs.writeFileSync(out + '/' + depth + '-' + width + '.png', Buffer.from(png.split(',')[1], 'base64'));
      assert.deepEqual(errors, []);
      assert.equal(result.error, 0);
      assert.equal(result.depth, !!depth);
      assert.ok(result.darkened > 0.01 && result.mean > 0 && result.mean < 50);
      console.log('PASS  ambient occlusion darkens the scene at width ' + width + ' with depthAO=' + depth);
    }
    await page.close();
  }
} finally {
  await browser.close();
}
