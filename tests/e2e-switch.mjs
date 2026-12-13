// Actual keyboard, gamepad menu and touch input. Stage the two hovers to make
// reach and timing independent of renderer speed (switch-checks covers physics).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium, startupTimeout } from '../tools/browser-safety.mjs';

const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:4382/';
const path = 'test-results/switch';
fs.mkdirSync(path, { recursive: true });
const executablePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find(fs.existsSync);
const browser = await chromium.launch({ executablePath, headless: true,
  args: ['--ignore-gpu-blocklist', '--use-angle=d3d11', '--enable-unsafe-swiftshader'] });

async function run(phone) {
  const kind = phone ? 'phone' : 'desktop';
  const ctx = await browser.newContext({ hasTouch: phone, isMobile: phone, deviceScaleFactor: 1,
    viewport: phone ? { width: 320, height: 568 } : { width: 1160, height: 740 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const wait = fn => page.waitForFunction(fn, undefined, { timeout: 20000 });
  const snap = name => page.screenshot({ path: path + '/' + kind + '-' + name + '.png' });
  const button = (selector, key) => phone ? page.tap(selector) : page.keyboard.press(key);
  const pick = (id, digit) => button(`.fleet [data-id="${id}"]`, 'Digit' + digit);
  const toggle = () => button('.touch-btn.attach', 'Space');
  const modal = page.locator('.overlay.show .fleet');
  const open = async () => { await button('.fleet-btn', 'Shift+KeyV'); await modal.waitFor(); };
  const pad = async i => {
    for (const value of [true, false]) {
      const frames = await page.evaluate(([i, value]) => {
        window.__pad.buttons[i] = { pressed: value, value: +value };
        return window.__helicoptea.frames;
      }, [i, value]);
      await page.waitForFunction(n => window.__helicoptea.frames >= n + 2, frames);
    }
  };
  try {
    await page.addInitScript(() => {
      localStorage.setItem('helicoptea.hint', '7');
      localStorage.setItem('helicoptea.assistTried', '1');
      navigator.getGamepads = () => window.__pad ? [window.__pad] : [];
    });
    await page.goto(base + '?aircraft=micro&lesson=0&view=chase&worldSpeed=1&quality=low');
    await page.waitForSelector('#start-btn:not(.hidden)', { timeout: startupTimeout(60000) });
    await page.click('#start-btn');
    await wait(() => window.__helicoptea.sim.time > 0.6 && !document.querySelector('#loading.show'));
    await page.evaluate(() => {
      const { sim } = window.__helicoptea, h = sim.heli;
      h.body.setTranslation({ x: -0.3, y: 0.48, z: 0.14 }, true);
      h.thrust = h.def.mass * 9.81; h.integ = 0; h.rotorSpeed = 1;
      h.updateCached();
    });
    await wait(() => !window.__helicoptea.sim.heli.grounded);
    await open();
    const time = await page.evaluate(() => window.__helicoptea.sim.time);
    assert.equal(await modal.locator('[data-act=fly]').count(), 4);
    assert.match(await modal.innerText(), /[Ss]ugar/);
    assert.ok(await modal.evaluate(el => [...el.querySelectorAll('button')].every(b => {
      const r = b.getBoundingClientRect();
      return r.height >= 44 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
    })));
    await snap('fleet');
    assert.equal(await page.evaluate(() => window.__helicoptea.sim.time), time);
    await pick('chinook', 2);
    await wait(() => window.__helicoptea.sim.aircraft === 'chinook' && !window.__helicoptea.paused);
    assert.ok(await page.evaluate(() => {
      const g = window.__helicoptea;
      return g.sim.heli.pos.y > 0.44 && g.viewMode === 'chase' && localStorage.getItem('helicoptea.aircraft') === 'chinook';
    }));
    console.log('PASS  ' + kind + ' picker pauses and switches in place without changing camera');
    if (!phone) {
      await page.keyboard.press('Digit1');
      await wait(() => window.__helicoptea.viewMode === 'cockpit');
      await page.keyboard.press('Shift+Digit3');
      await wait(() => window.__helicoptea.sim.aircraft === 'skycrane' && window.__helicoptea.cockpit.kind === 'skycrane');
      await page.keyboard.press('Shift+Digit1');
      await wait(() => window.__helicoptea.sim.aircraft === 'micro' && window.__helicoptea.cockpit.kind === 'micro');
      assert.equal(await page.evaluate(() => window.__helicoptea.viewMode), 'cockpit');
      await page.keyboard.press('Digit2');
      await wait(() => window.__helicoptea.viewMode === 'chase');
      console.log('PASS  Shift+number keeps the current cockpit, plain digits still change camera');
    }
    await page.evaluate(() => {
      const { sim } = window.__helicoptea;
      const h = sim.heli, p = sim.sugar.cubes[4].track.currP;
      h.body.setTranslation({ x: p.x, y: 0.163, z: p.z }, true);
      h.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      h.updateCached();
    });
    await wait(() => document.querySelector('.prompt').textContent.includes('K-MAX for sugar'));
    if (phone) {
      assert.equal(await page.locator('.touch-btn.attach .lbl').textContent(), 'Swap');
      assert.ok(await page.evaluate(() => !document.querySelector('.toast.show') ||
        getComputedStyle(document.querySelector('.rotate-nudge')).visibility === 'hidden'));
    }
    await snap('offer');
    await toggle();
    await wait(() => !!window.__helicoptea.sim.sugar.candidate());
    await toggle();
    await wait(() => !!window.__helicoptea.sim.sugar.held);
    if (phone) await open(); else await page.keyboard.press('KeyV');
    await modal.waitFor();
    assert.match(await modal.innerText(), /Drops cube/);
    await snap('warning');
    await button('[data-act=closefleet]', 'Escape');
    await wait(() => !window.__helicoptea.paused);
    assert.ok(await page.evaluate(() => !!window.__helicoptea.sim.sugar.held));
    await open(); await pick('micro', 1);
    await wait(() => !window.__helicoptea.paused && window.__helicoptea.sim.aircraft === 'micro');
    assert.ok(await page.evaluate(() => !window.__helicoptea.sim.sugar.held && window.__helicoptea.sim.heli.pos.y > 0.13));
    console.log('PASS  ' + kind + ' contextual switch, deliberate grab, cancellation with cargo and confirmed release');

    if (phone) {
      await page.setViewportSize({ width: 844, height: 390 });
      await open();
      await snap('landscape');
      await pick('skycrane', 3);
      await wait(() => window.__helicoptea.sim.aircraft === 'skycrane' && !window.__helicoptea.paused);
      console.log('PASS  landscape touch switch');
    } else {
      await page.evaluate(() => {
        window.__pad = { id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)', index: 0, mapping: 'standard', connected: true,
          axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
      });
      await pad(8); await page.locator('.overlay.show .pause').waitFor();
      await pad(2); await modal.waitFor();
      await pad(13); await pad(0);
      await wait(() => window.__helicoptea.sim.aircraft === 'skycrane' && !window.__helicoptea.paused);
      console.log('PASS  pad Pause, X, D-pad, A selects and resumes');
    }
    assert.deepEqual(errors, []);
  } catch (e) {
    await snap('failure');
    console.error(errors, await page.evaluate(() => document.body.innerText.slice(-460)));
    throw e;
  } finally { await ctx.close(); }
}
try { await run(false); await run(true); } finally { await browser.close(); }
