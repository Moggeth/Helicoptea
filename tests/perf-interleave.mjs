// Compare two production builds at matched simulated times. Only one page advances per block.
// node tests/perf-interleave.mjs BEFORE_URL AFTER_URL [micro chinook skycrane]
// Pass --water instead of aircraft names for low Micro hovers over the mug and pond.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { chromium, startupTimeout } from '../tools/browser-safety.mjs';

const [before, after, ...selection] = process.argv.slice(2);
if (!after) throw Error('Supply baseline and candidate preview URLs');
const water = selection.includes('--water');
const planes = water ? ['micro'] : selection.length ? selection : ['micro', 'chinook', 'skycrane'];
const executablePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find(fs.existsSync);
const browser = await chromium.launch({ executablePath, headless: true, args: [
  '--ignore-gpu-blocklist', '--use-angle=d3d11', '--disable-gpu-vsync', '--disable-frame-rate-limit',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
] });
const rows = [], errors = [], out = 'test-results/perf';
fs.mkdirSync(out, { recursive: true });
async function setup(url, aircraft) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url + '?quality=high&dynres=0&record=0&worldSpeed=1&aircraft=' + aircraft);
  await page.waitForSelector('#start-btn:not(.hidden)', { timeout: startupTimeout(90000) });
  await page.evaluate(async (water) => {
    const H = window.__helicoptea;
    const native = window.requestAnimationFrame.bind(window);
    const queue = new Map();
    let id = 0;
    // Collect the next game callback. Keep native RAF for pacing and real performance.now for timing.
    window.requestAnimationFrame = fn => { queue.set(++id, fn); return id; };
    window.cancelAnimationFrame = key => queue.delete(key);
    let clock = await new Promise(native);
    document.querySelector('#start-btn').click();
    H.doAction('skiphints');
    H.sim.assist = true;
    H.sim.damage.rotorStrikes = false;
    const ap = window.pilot = new H.Autopilot();
    const input = H.input.update.bind(H.input);
    H.input.update = dt => Object.assign(input(dt), ap.update(H.sim.heli, null, null, dt));
    // A 120 Hz simulation display would render the 60 Hz hook camera every second frame.
    H.loadCam.every = 2;
    H.loadCam.period = 0;
    let washMs = 0;
    if (water) {
      const time = (o, name) => {
        const run = o[name].bind(o);
        o[name] = (...args) => {
          const start = performance.now();
          const result = run(...args);
          washMs += performance.now() - start;
          return result;
        };
      };
      const l = H.view.liquid;
      time(l, 'couple');
      time(l, 'update');
      for (const s of l.surfaces) time(s, 'update');
    }
    window.measure = async (frames) => {
      if (H.paused) H.doAction('resume');
      const initial = H.frames;
      let start, steps, calls = 0, tris = 0;
      const ms = [];
      for (let i = -12; i < frames; i++) {
        await new Promise(native);
        if (i === 0) { start = performance.now(); steps = H.sim.stepCount; washMs = 0; }
        clock += 1000 / 120;
        const callbacks = [...queue.values()];
        queue.clear();
        const t = performance.now();
        for (const fn of callbacks) fn(clock);
        if (i >= 0) {
          ms.push(performance.now() - t);
          calls += H.renderer.info.render.calls;
          tris += H.renderer.info.render.triangles;
        }
      }
      const elapsed = performance.now() - start;
      if (H.frames - initial !== frames + 12 || H.paused || H.sim.state !== 'flying' ||
          H.renderer.getPixelRatio() !== 1 || Math.abs(H.sim.stepCount - steps - 2 * frames) > 1)
        throw Error('Invalid flight sample: ' + JSON.stringify([H.frames - initial, H.paused, H.sim.state, H.sim.stepCount - steps]));
      if (water && !H.view.liquid.stats.coupled) throw Error('Hover missed the water');
      return { ms, wallMs: elapsed / frames, calls: calls / frames, triangles: tris / frames, view: H.viewMode,
        wash: water ? washMs / frames : undefined };
    };
  }, water);
  return page;
}

const median = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
function describe(samples) {
  const times = samples.flatMap(r => r.ms).sort((a, b) => a - b);
  return { cpu: median(times), p99: times[Math.floor(times.length * 0.99)],
    wall: median(samples.map(r => r.wallMs)), calls: Math.round(median(samples.map(r => r.calls))),
    triangles: Math.round(median(samples.map(r => r.triangles))),
    wash: water ? median(samples.map(r => r.wash)) : undefined };
}

try {
  for (const aircraft of planes) {
    const pages = [await setup(before, aircraft), await setup(after, aircraft)];
    for (const place of water ? ['mug', 'pond'] : ['house', 'garden']) for (const view of water ? ['chase'] : ['chase', 'cockpit']) {
      for (const page of pages) {
        await page.evaluate(async ([aircraft, place, view]) => {
          const H = window.__helicoptea, h = H.sim.heli, p = h.body.translation();
          const to = place === 'mug' ? { x: .14, y: .171, z: -.13 }
            : place === 'pond' ? { x: -9, y: H.view.liquid.waterAt(-9, -39) + .13, z: -39 }
            : place === 'house' ? { x: 0.26, y: 0.256, z: -0.03 } : { x: 0.35, y: 0.15, z: -2.6 };
          to.y += { micro: 0, chinook: 0.1, skycrane: 0.16 }[aircraft];
          h.body.setTranslation(to, true);
          h.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
          for (const seg of h.hose?.segs || []) {
            const q = seg.body.translation();
            seg.body.setTranslation({ x: q.x + to.x - p.x, y: q.y + to.y - p.y, z: q.z + to.z - p.z }, true);
            seg.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
          }
          pilot.target.copy(to);
          pilot.maxSpeed = 0.05;
          H.setView(view);
          H.doAction('recenter');
          await window.measure((place === 'house' && view === 'chase') || place === 'mug' ? 280 : 120);
        }, [aircraft, place, view]);
      }
      const samples = [[], []];
      for (let round = 0; round < 5; round++) {
        for (const i of round % 2 ? [1, 0] : [0, 1]) {
          const r = await pages[i].evaluate(() => window.measure(60));
          assert.equal(r.view, view);
          assert.deepEqual(errors, []);
          samples[i].push(r);
        }
      }
      const row = { aircraft, place, view, before: describe(samples[0]), after: describe(samples[1]) };
      console.log(JSON.stringify(row));
      rows.push({ ...row, samples });
    }
    for (const page of pages) await page.close();
  }
} finally {
  await browser.close();
  fs.writeFileSync(out + (water ? '/water.json' : '/interleave.json'), JSON.stringify({ before, after, rows, errors }, null, 2));
}
