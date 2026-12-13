// Real input paths for the K-MAX. Stage the hover, then use the live hook
// controls and Rapier. The full flight without placement is in kmax-checks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium, startupTimeout } from '../tools/browser-safety.mjs';

const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:4375/';
const executablePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find(fs.existsSync);
const browser = await chromium.launch({ executablePath, headless: true,
  args: ['--ignore-gpu-blocklist', process.platform === 'win32' ? '--use-angle=d3d11' : '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
fs.mkdirSync('test-results/kmax', { recursive: true });

async function run(phone) {
  const ctx = await browser.newContext({ hasTouch: phone, isMobile: phone, deviceScaleFactor: 1,
    viewport: phone ? { width: 320, height: 568 } : { width: 1140, height: 740 } });
  const page = await ctx.newPage(), errors = [];
  const capture = name => page.screenshot({ path: 'test-results/kmax/' + name + '.png' });
  const wait = fn => page.waitForFunction(fn, null, { timeout: 15000 });
  const frames = async (n = 5) => {
    const end = await page.evaluate(n => window.__helicoptea.frames + n, n);
    await page.waitForFunction(t => window.__helicoptea.frames >= t, end, { timeout: 15000 });
  };
  page.on('pageerror', e => { console.error(e.stack); errors.push(e.message); });
  page.on('console', m => { if (m.type() === 'error') { console.error(m.text()); errors.push(m.text()); } });
  await page.addInitScript(() => localStorage.setItem('helicoptea.hint', '7'));
  try {
    await page.goto(base + '?view=chase&worldSpeed=1&aircraft=' + (phone ? 'kmax' : 'micro'));
    await page.waitForSelector('#start-btn:not(.hidden)', { timeout: startupTimeout(60000) });
    if (!phone) await page.click('[data-aircraft=kmax]');
    assert.equal(await page.locator('[data-aircraft=kmax]').getAttribute('aria-checked'), 'true');
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('[data-aircraft]')].every(b => {
      const r = b.getBoundingClientRect(); return r.height >= 44 && r.left >= 0 && r.right <= innerWidth;
    })));
    await capture(phone ? 'phone-picker' : 'picker');
    if (phone) await page.tap('#start-btn'); else await page.click('#start-btn');
    await wait(() => window.__helicoptea?.started && window.__helicoptea.sim.time > 0.35);
    await page.evaluate(() => {
      const g = window.__helicoptea;
      g.doAction('skiphints');
      const h = g.sim.heli, p = g.sim.sugar.cubes[4].track.currP;
      h.body.setTranslation({ x: p.x, y: 0.174, z: p.z }, true);
      h.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      h.thrust = h.def.mass * 9.81;
      h.integ = 0;
      h.updateCached();
    });
    await wait(() => window.__helicoptea.sim.sugar.candidate());
    await frames();
    if (phone) {
      assert.ok(await page.evaluate(() =>
        document.querySelector('.pill').getBoundingClientRect().right < document.querySelector('.hud-tr').getBoundingClientRect().left
      ), 'Assist and Restart separated');
    }
    await capture(phone ? 'phone-grab' : 'grab');
    const toggle = () => phone ? page.tap('.touch-btn.attach') : page.keyboard.press('Space');
    await toggle();
    await wait(() => window.__helicoptea.sim.sugar.held && window.__helicoptea.view.tongs.tongs.userData.grip > 0.98);
    console.log('PASS  ' + (phone ? '320px touch' : 'desktop') + ' selection and grab');
    if (!phone) {
      await page.keyboard.down('KeyW');
      await wait(() => window.__helicoptea.sim.heli.pos.y > 0.30);
      await page.keyboard.up('KeyW');
      await frames();
      assert.ok(await page.evaluate(() => window.__helicoptea.sim.sugar.held.track.currP.y > 0.1));
      await capture('chase');
      if (process.env.KMAX_CAPTURE) {
        await page.evaluate(() => { document.querySelector('#hud').style.visibility = 'hidden'; });
        for (const [name, offset] of Object.entries({ hero: [0.22, 0.055, -0.255], side: [0.295, 0, 0], top: [0, 0.35, 0.001], front: [0, 0, -0.31], rear: [0, 0, 0.31] })) {
          await page.evaluate(d => {
            const g = window.__helicoptea, p = g.sim.heli.pos;
            g.freeCam.on = true;
            g.freeCam.pos.fromArray(d).add(p);
            g.freeCam.look.copy(p).y -= 0.043;
          }, offset);
          await frames();
          await capture(name);
        }
        await page.evaluate(() => { window.__helicoptea.freeCam.on = false; document.querySelector('#hud').style.visibility = ''; });
      }
      await page.keyboard.press('Digit1');
      await wait(() => window.__helicoptea.cockpit.kind === 'kmax' && window.__helicoptea.view.firstPerson);
      await frames(12);
      await capture('cockpit');
      await page.keyboard.press('Digit2');
      await frames();
      await page.evaluate(() => {
        const g = window.__helicoptea, h = g.sim.heli, c = g.sim.cups[1], it = g.sim.sugar.held;
        const pt = h.pos.clone().set(c.x, 0.295, c.z);
        it.body.setTranslation(pt.clone().sub(h.pos).add(it.track.currP), true);
        h.body.setTranslation(pt, true);
        h.updateCached();
      });
      await frames();
    }
    await toggle();
    await wait(() => !window.__helicoptea.sim.sugar.held);
    if (!phone) {
      await wait(() => window.__helicoptea.sim.cups[1].sugar > 0.05);
      console.log('PASS  lift, cockpit, release and dissolution');
      await page.evaluate(() => window.__helicoptea.openReplay());
      await wait(() => window.__helicoptea.replay.active && window.__helicoptea.replay.stage.alive);
      await frames();
      assert.ok(await page.evaluate(() => window.__helicoptea.view.tongs.root.visible));
      await page.keyboard.press('Escape');
      await wait(() => !window.__helicoptea.replay.active);
      await page.evaluate(() => {
        const g = window.__helicoptea;
        if (g.paused) g.doAction('resume');
        g.sim.crash('impact', 2);
      });
      await wait(() => window.__helicoptea.view.debris.size === 13);
      console.log('PASS  replay and breakup');
    }
    await page.evaluate(() => window.__helicoptea.setAircraft('micro'));
    await frames();
    assert.ok(await page.evaluate(() => {
      const v = window.__helicoptea.view;
      return !v.kmaxModel.visible && !v.tongs.root.visible && v.heliModel.visible;
    }));
    assert.deepEqual(errors, []);
    console.log('PASS  clean switch back to micro, no rendering errors');
  } catch (err) {
    await capture(phone ? 'failure-phone' : 'failure');
    console.error(await page.evaluate(() => {
      const g = window.__helicoptea;
      return { aircraft: g?.sim.aircraft, state: g?.sim.state, pos: g?.sim.heli?.pos, view: g?.viewMode, paused: g?.paused, hint: document.body.innerText.slice(0, 300) };
    }));
    throw err;
  } finally { await ctx.close(); }
}

try { await run(false); await run(true); } finally { await browser.close(); }
