import './styles.css';
import * as tuningKnobs from './tuning/knobs.js';
import { Tuning } from './tuning/tuning.js';
import { TuningPanel } from './ui/tuningPanel.js';
import * as THREE from 'three';
import { CFG } from './config.js';
import { initPhysics, RAPIER, GROUPS } from './sim/physics.js';
import { Sim } from './sim/sim.js';
import { buildKitchen } from './render/kitchen.js';
import { View, SHADOW_ONLY } from './render/view.js';
import { FollowCamera } from './render/camera.js';
import { Input, buzz, setHaptics } from './input/input.js';
import { PhoneHaptics, hapticForEvent, IS_IOS } from './input/phoneHaptics.js';
import { Audio } from './audio/audio.js';
import { bindUi } from './audio/ui.js';
import { Hud } from './ui/hud.js';
import { Flow } from './game/flow.js';
import { Tutorial } from './game/tutorial.js';
import { Debug } from './debug.js';
import { Autopilot } from './sim/autopilot.js';
import { Post } from './render/post.js';
import { AIRCRAFT_IDS, AIRCRAFT_NAMES, gearDrop } from './sim/aircraft.js';
import { CockpitRig, LoadCamera, SEATS } from './render/cockpitCam.js';
import { Cockpit } from './render/cockpit.js';
import { DepthCues, DEPTH_DEFAULTS } from './render/depthCues.js';
import { FlightRecorder } from './replay/recorder.js';
import { FlightStore } from './replay/store.js';
import { ReplayStage } from './replay/stage.js';
import { ReplayViewer } from './replay/viewer.js';
import { stageCrash, STAGES } from './sim/crashStage.js';
import { CrashCinema, crashMessage, crashTitle } from './game/crashCinema.js';
import { CAM_IDS, CAM_NAME, DEFAULT_CYCLE, LockedRig, BoltRig } from './render/cameraModes.js';
import { FrameStats } from './perf.js';
import { FpsMeter } from './ui/fpsMeter.js';
import { ShadowCache } from './render/shadowCache.js';
import { warmInSteps } from './render/warmup.js';
import { PhoneRender } from './render/phoneRender.js';
import { sortOpaqueByProgram } from './render/drawOrder.js';
import { MatrixUpdater } from './render/matrixUpdate.js';
import { gpuEstimate } from './render/gpuBudget.js';
import { AIRCRAFT_ICONS } from './ui/aircraftIcons.js';
import { warmEverything } from './render/prewarm.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const BUILD_ID = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'unknown';
const store = {
  get(k, d) { try { const v = localStorage.getItem(`helicoptea.${k}`); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`helicoptea.${k}`, String(v)); } catch { /* ignore */ } },
};

// ---------------------------------------------------------------- error handling
let fatal = false;
function showError(msg, detail) {
  if (fatal) return;
  fatal = true;
  store.set('booting', ''); // a script error is not a memory crash: don't lower the quality for it
  console.error('[Helicoptea] fatal:', msg, detail || '');
  // Keep a small local crash history even after this tab or its devtools have been closed.
  try {
    const history = JSON.parse(store.get('errors', '[]'));
    const entry = { at: new Date().toISOString(), build: BUILD_ID, message: msg, detail: String(detail?.stack || detail || '').slice(0, 6000) };
    store.set('errors', JSON.stringify([...(Array.isArray(history) ? history : []), entry].slice(-20)));
  } catch { /* reporting must not hide the original failure */ }
  $('error-msg').textContent = msg;
  $('loading').classList.remove('show');
  $('error').classList.add('show');
}
// Once the game is running, an error thrown by one input or menu handler (a phone's odd touch sequence, say)
// is logged and the game carries on: the frame loop and the sim are untouched by it. An error inside the
// frame itself, during loading, or several in quick succession still stop the game.
let running = false, inFrame = false;
const softErrors = [];
function logError(message, detail) {
  console.error('[Helicoptea] error (game continues):', message, detail || '');
  try {
    const history = JSON.parse(store.get('errors', '[]'));
    const entry = { at: new Date().toISOString(), build: BUILD_ID, message: `(continued) ${message}`, detail: String(detail?.stack || detail || '').slice(0, 6000) };
    store.set('errors', JSON.stringify([...(Array.isArray(history) ? history : []), entry].slice(-20)));
  } catch { /* ignore */ }
}
window.addEventListener('error', (e) => {
  const now = performance.now();
  while (softErrors.length && now - softErrors[0] > 10000) softErrors.shift();
  if (running && !inFrame && softErrors.push(now) <= 5) { logError(e.message, e.error); return; }
  showError('An unexpected error stopped the game. Reloading usually fixes it.', e.error || e.message);
});
window.addEventListener('unhandledrejection', (e) => showError('Something failed while loading. Please reload.', e.reason));

// ---------------------------------------------------------------- quality
const IS_TOUCH = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
const PRESETS = {
  // Ultra: everything at full resolution, true refraction in the glass. Built for screenshots, not 4K at 120 Hz.
  ultra: { name: 'ultra', dprCap: 2, shadows: 2048, particles: 520, textureSize: 2048, steam: 1, antialias: true, transmission: true, ao: true, aoSamples: 16, aoMaxHeight: 0 },
  // High: the signed-off look, with ambient occlusion worked out at no more than ~1080 lines (it is a soft,
  // denoised term, so a 4K screen gets it at half resolution) and tinted glass instead of a refraction pass.
  high: { name: 'high', dprCap: 2, shadows: 2048, particles: 520, textureSize: 2048, steam: 1, antialias: true, transmission: false, ao: true, aoSamples: 16, aoMaxHeight: 1100 },
  medium: { name: 'medium', dprCap: 1.5, shadows: 1024, particles: 360, textureSize: 1024, steam: 0.7, antialias: true, transmission: false, ao: !IS_TOUCH, aoSamples: 8, aoMaxHeight: 720 },
  low: { name: 'low', dprCap: 1, shadows: 512, particles: 220, textureSize: 1024, steam: 0.4, antialias: false, transmission: false, ao: false },
};
// Safe mode: the low tier with smaller textures and without the neighbourhood around the house and garden
// (the big map roughly doubles what a phone holds while loading). Only the crash guard picks it.
const SAFE = { ...PRESETS.low, safe: true, noWorld: true, textureSize: 512, particles: 160 };
const qualitySetting = params.get('quality') || store.get('quality', 'auto');
// Crash guard. A tab killed for memory or a reset GPU runs no more of our code, so each load leaves a
// 'booting' mark that is only cleared once the game has run for a while (or the page was put away). A mark
// still there at the next load means the last one died: Auto then steps down a tier and remembers it
// ('safeTier'), as it does after a lost graphics context (see boot()). Picking a quality clears it.
// A phone goes straight to safe mode: its low tier holds about as much memory as medium does.
const TIERS = ['safe', 'low', 'medium', 'high', 'ultra'];
const lowerTier = (name) => (IS_TOUCH && name !== 'ultra' && name !== 'high' ? 'safe' : TIERS[Math.max(0, TIERS.indexOf(name) - 1)]);
const autoTier = IS_TOUCH ? 'medium' : 'high';
let safeTier = TIERS.includes(store.get('safeTier', '')) ? store.get('safeTier') : null;
const diedLastTime = !!store.get('booting', '') && (!navigator.webdriver || params.get('crashguard') === '1');
if (diedLastTime && !PRESETS[qualitySetting]) {
  safeTier = lowerTier(safeTier && TIERS.indexOf(safeTier) < TIERS.indexOf(autoTier) ? safeTier : autoTier);
  store.set('safeTier', safeTier);
}
// Where the last load got to (see setProgress): when it died, the start screen says so, so a crash that
// leaves no other trace (the browser killed) can still be pinned to a step.
const lastStep = diedLastTime ? store.get('bootStep', '') : '';
store.set('booting', String(Date.now()));
const autoPreset = safeTier && TIERS.indexOf(safeTier) < TIERS.indexOf(autoTier) ? (safeTier === 'safe' ? SAFE : PRESETS[safeTier]) : PRESETS[autoTier];
const quality = { ...(PRESETS[qualitySetting] || autoPreset) };
quality.setting = qualitySetting;
quality.fallback = !PRESETS[qualitySetting] && autoPreset !== PRESETS[autoTier];
// The phone renderer (render/phoneRender.js): Lambert materials, batched draws, no shadow maps. On every
// touch device; ?phone=0 / ?phone=1 force it off or on (to compare, or to try it on a desktop).
quality.phone = params.get('phone') === '1' || (IS_TOUCH && params.get('phone') !== '0');
if (quality.phone) quality.shadows = 0;
const applyAoParam = () => {
  quality.depthAO = params.get('depthAO') !== '0';
  if (params.get('ao') === '0') quality.ao = false;
  if (params.get('ao') === '1') quality.ao = true;
};
applyAoParam();
// A software renderer (no usable GPU: SwiftShader, Windows' Basic Render Driver / WARP, Mesa llvmpipe) is
// limited by how many pixels it shades, so there Auto picks the low tier and every tier renders at most
// about SOFTWARE_PIXELS pixels, upscaled. That keeps such machines (and GPU-less CI runners) playable.
const SOFTWARE_GL = /SwiftShader|Basic Render Driver|llvmpipe|softpipe|Software Rasterizer|WARP/i;
const SOFTWARE_PIXELS = 100000;

let stepText = 'Starting';
function setProgress(frac, text) {
  $('load-fill').style.width = `${Math.round(frac * 100)}%`;
  if (text) { $('load-status').textContent = text; stepText = text.replace(/…$/, ''); }
  breadcrumb(`${stepText} (${Math.round(frac * 100)}%)`);
}
function breadcrumb(step) { store.set('bootStep', `${step} · ${quality.safe ? 'safe mode' : quality.name}${quality.phone ? ', phone renderer' : ''}`); }
if (lastStep) {
  const p = document.createElement('p');
  p.className = 'load-hint last-step';
  p.textContent = `Last time the game stopped at: ${lastStep}`;
  $('load-status').after(p);
  console.warn('[Helicoptea] the last load stopped at:', lastStep);
}

async function boot() {
  const t0 = performance.now();
  setProgress(0.05, 'Checking the graphics card…');
  const canvas = $('game');
  const probe = document.createElement('canvas').getContext('webgl2');
  if (!probe) { $('loading').classList.remove('show'); $('unsupported').classList.add('show'); console.warn('[Helicoptea] WebGL2 unavailable'); return; }
  const probeInfo = probe.getExtension('WEBGL_debug_renderer_info');
  quality.software = SOFTWARE_GL.test(probeInfo ? probe.getParameter(probeInfo.UNMASKED_RENDERER_WEBGL) : probe.getParameter(probe.RENDERER));
  if (quality.software && !PRESETS[qualitySetting]) { Object.assign(quality, PRESETS.low); applyAoParam(); }
  // Give the probe's context back now: a phone has room for few of them, and this one held a framebuffer.
  probe.getExtension('WEBGL_lose_context')?.loseContext();

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: quality.antialias, powerPreference: 'high-performance', stencil: false });
  } catch (err) {
    $('loading').classList.remove('show'); $('unsupported').classList.add('show'); console.warn('[Helicoptea] renderer failed', err); return;
  }
  renderer.info.autoReset = false; // the AO composer renders several passes per frame; count them all
  sortOpaqueByProgram(renderer);
  // Asked now, while nothing is queued for the GPU: three.js reads it with a getParameter() that waits for
  // all queued GL work, and the first texture to ask for it during loading stalled ~130 ms.
  renderer.capabilities.getMaxAnisotropy();
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = quality.shadows > 0;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // Shadow maps are drawn once per frame (see frame()), not again for every pass that renders the scene
  // (the AO normal pass and the hook camera would otherwise each redraw every shadow caster).
  renderer.shadowMap.autoUpdate = false;
  // A lost context (the GPU was reset, or the browser took its memory back) can't be rebuilt in place, so
  // on Auto the game reloads itself once a tier lower; after that, or on a chosen quality, it asks.
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    let retried = false;
    try { retried = sessionStorage.getItem('helicoptea.lostReload') === '1'; } catch { /* ignore */ }
    const now = quality.safe ? 'safe' : quality.name, lower = lowerTier(now);
    if (!PRESETS[qualitySetting] && !retried && lower !== now) {
      store.set('safeTier', lower);
      store.set('booting', '');
      try { sessionStorage.setItem('helicoptea.lostReload', '1'); } catch { /* ignore */ }
      console.warn(`[Helicoptea] graphics context lost on ${quality.name}; reloading on ${lower}`);
      $('load-status').textContent = 'The graphics ran out of room. Restarting with lighter graphics…';
      $('loading').classList.remove('fade');
      $('loading').classList.add('show');
      setTimeout(() => location.reload(), 600);
      return;
    }
    showError('The graphics context was lost (the GPU may have been reset). Reload to continue, or pick a lower Quality in Settings.');
  });

  setProgress(0.15, 'Starting the physics…');
  await initPhysics();
  setProgress(0.3, 'Filling the cups…');
  const wantAircraft = params.get('aircraft') || store.get('aircraft', 'micro');
  // Phones and the low tier get fewer loose props (they also sleep when still).
  quality.liteProps = IS_TOUCH || quality.name === 'low';
  // Touch devices and the low tier also get the lighter rendering paths (shadows of moving things redrawn
  // every other frame, a coarser table runner, a slower hook camera). Desktop high/ultra/medium are untouched.
  quality.lite = quality.liteProps;
  // Flight tuning board: written into CFG before the sim is built (gravity, drag, power, ...).
  const tuning = new Tuning();
  const sim = new Sim({ aircraft: AIRCRAFT_IDS.includes(wantAircraft) ? wantAircraft : 'micro', lite: quality.liteProps });
  // Rotor strikes break the blades (on by default; off, blades pass through scenery).
  sim.damage.rotorStrikes = (params.get('rotorStrikes') || store.get('rotorStrikes', '1')) !== '0';

  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false; // updated once per frame in frame(), before the first render
  const matrices = new MatrixUpdater(scene);   // ...and only where something moved
  const camera = new THREE.PerspectiveCamera(CFG.camera.fov, innerWidth / innerHeight, 0.01, 420);
  // Viewport size, read once per resize: reading innerWidth/innerHeight inside the frame, after the HUD has
  // touched the DOM, forces a synchronous style and layout pass each time.
  let vw = innerWidth, vh = innerHeight;
  // Yield between heavy steps so the progress bar paints.
  const tick = () => new Promise((r) => setTimeout(r, 0));
  let stepN = 0;
  const kitchenSteps = ['Lighting the kitchen', 'Laying the table', 'Hanging the curtains', 'Setting out the china'];
  await tick();
  const kitchen = buildKitchen(scene, renderer, quality, (msg) => { stepN++; setProgress(0.3 + 0.4 * stepN / kitchenSteps.length, `${msg}…`); }, sim);
  await tick();
  const view = new View(scene, sim, quality, kitchen);
  // The sun's shadows from everything that stands still are drawn once and reused (see shadowCache.js).
  const shadowCache = new ShadowCache(renderer, scene, kitchen.sun);
  if (params.get('shadowcache') === '0') shadowCache.enabled = false;
  {
    // Shadow-only meshes (the cockpit view's own airframe) are visible to the shadow maps alone.
    const sm = renderer.shadowMap, smRender = sm.render.bind(sm);
    sm.render = (...a) => { SHADOW_ONLY.visible = true; smRender(...a); SHADOW_ONLY.visible = false; };
  }
  const camRig = new FollowCamera(camera);
  const depth = new DepthCues(scene, sim, view);
  for (const k of Object.keys(DEPTH_DEFAULTS)) depth.set(k, store.get(`cue.${k}`, DEPTH_DEFAULTS[k] ? '1' : '0') === '1');
  const post = new Post(renderer, scene, camera, quality);
  depth.linearBlend = post.enabled;
  // First person: pilot's-eye rig, cockpit interiors drawn over the world, and the belly hook camera.
  const loadCam = new LoadCamera(renderer, quality);
  const cockpit = new Cockpit(renderer, scene, quality, kitchen, loadCam, sim.aircraft);
  const fpRig = new CockpitRig();
  // Phones: cheap materials now (so the warm-up below compiles those), batched draws once it is all built.
  // (?phonebatch=0 leaves the draws unbatched, for comparing on a real phone.)
  const phone = quality.phone ? new PhoneRender(renderer, [scene, cockpit.scene], { fill: 6 }) : null;
  if (phone) { phone.convert(scene); phone.convert(cockpit.scene); if (params.get('phonebatch') !== '0') { phone.batch(scene); phone.batch(cockpit.scene); } }
  // The neighbourhood's detail dissolves near its draw distance: those shader variants, made from the
  // materials as drawn now, join the warm-up below.
  if (kitchen.garden.world) kitchen.garden.world.prepareFades();
  setProgress(0.78, 'Warming the shaders…');
  await tick();
  // Phones build the programs a few at a time (render/warmup.js): all at once is the long stall that can
  // get the tab's graphics reset or the tab killed. Desktops keep the single, quicker pass.
  const stepped = quality.lite || params.get('warm') === 'steps';
  const warm = async (root, cam, lights, from, to) => {
    if (stepped) await warmInSteps(renderer, root, cam, lights, { onStep: (f) => setProgress(from + (to - from) * f) });
    else if (renderer.compileAsync) await renderer.compileAsync(root, cam);
    else renderer.compile(root, cam);
  };
  // Materials drawn into a render target (the AO pipeline, the hook camera) use a different shader variant
  // from the screen's: build those now too, or each one compiles mid-flight the first time it is seen.
  // (Not on phones: there it is only the cockpit's hook camera, so its programs compile when that first runs
  // rather than doubling what loading compiles.)
  const hadTarget = !!post.target;
  if (!stepped && renderer.compileAsync) {
    // Desktops: the screen's variants, the target's and the cockpit's all start compiling at once, so the
    // driver builds them side by side rather than in three waits one after another.
    const jobs = [renderer.compileAsync(scene, camera)];
    if (!quality.phone) {
      post.ensureTarget();
      renderer.setRenderTarget(post.target);
      jobs.push(renderer.compileAsync(scene, camera));   // (compile() runs now, against the bound target)
      renderer.setRenderTarget(null);
    }
    for (const it of Object.values(cockpit.interiors)) it.group.visible = true;
    jobs.push(renderer.compileAsync(cockpit.scene, cockpit.camera));
    for (const it of Object.values(cockpit.interiors)) it.group.visible = false;
    await Promise.all(jobs);
    setProgress(0.88);
  } else {
    await warm(scene, camera, scene, 0.78, 0.88);
    if (!quality.phone) {
      post.ensureTarget();
      renderer.setRenderTarget(post.target);
      await warm(scene, camera, scene, 0.88, 0.96);
      renderer.setRenderTarget(null);
    }
    for (const it of Object.values(cockpit.interiors)) it.group.visible = true;
    await warm(cockpit.scene, cockpit.camera, cockpit.scene, 0.96, 1);
    for (const it of Object.values(cockpit.interiors)) it.group.visible = false;
  }
  // compile() only reaches what is visible and in view, and never the shadow maps. On desktops, draw one
  // real frame of everything instead, hidden effects and off-screen props included, through every path a
  // flight uses (the shadow maps, the half-float target, the screen, the cockpit): otherwise each shader
  // still compiles the first time its object shows up, a 100-300 ms freeze mid-flight. Wreck pieces are
  // clones with variants of their own, so a sample of each is warmed too (its materials stay referenced
  // so the programs aren't freed).
  const wrecks = view.wreckSamples();
  view.warmWrecks = wrecks;
  if (stepped) {
    // Phones compile only, a batch at a time (warmInSteps already reaches hidden objects): drawing
    // everything would upload every hidden mesh and texture and about double the GPU memory, and the
    // cockpit panel is painted when the cockpit first opens, as before.
    const extra = new THREE.Group();
    for (const w of wrecks) extra.add(w);
    await warm(extra, camera, scene, 1, 1);
    await warm(cockpit.pipScene, cockpit.pipCam, cockpit.pipScene, 1, 1);
  } else {
    setProgress(0.9, 'Warming the shaders…');
    await tick();
    cockpit.prepare(sim.aircraft);
    for (const w of wrecks) scene.add(w);
    warmEverything(renderer, [scene, cockpit.scene, cockpit.pipScene], () => {
      const sc = shadowCache.enabled;
      shadowCache.enabled = false;
      renderer.shadowMap.needsUpdate = true;
      post.viaTarget = true; post.render();
      post.viaTarget = false; renderer.shadowMap.needsUpdate = true; post.render();
      loadCam.render(scene, true);
      cockpit.render();
      cockpit.setPipRect({ x: 0, y: 0, s: 64 }, vw, vh); cockpit.renderPip(); cockpit.setPipRect(null, vw, vh);
      shadowCache.enabled = sc;
    });
    for (const w of wrecks) scene.remove(w);
  }
  // Without AO that full-screen, multisampled half-float target (~40 MB on a phone) was only needed to pick
  // the shader variants; it comes back when the hook camera first runs.
  if (!hadTarget && quality.lite) post.releaseTarget();
  setProgress(1, 'Ready');
  // Phones: the hook camera's shader variants (drawn into a target: linear, not tone mapped) compile in the
  // background while the start screen waits, a batch at a time, against a tiny target of the same kind.
  if (quality.phone) {
    setTimeout(async () => {
      const t = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
      // A context lost meanwhile ends it quietly (the loss has its own handling above).
      breadcrumb('Start screen, warming the hook camera shaders');
      try { await warmInSteps(renderer, scene, camera, scene, { batch: 8, target: t, stop: () => renderer.getContext().isContextLost() }); } catch (err) { if (!renderer.getContext().isContextLost()) console.warn('[Helicoptea] background warm-up', err); } finally { t.dispose(); if (!started) breadcrumb('Start screen'); }
    }, 300);
  }

  const input = new Input($('touch'));
  input.bindCanvas(canvas);
  input.setTouchLayout(store.get('touchLayout', 'classic'), store.get('touchSize', 'medium'));
  if (IS_TOUCH) input.source = 'touch';
  // Phone taps for what the aircraft feels (touch only; a controller rumbles instead).
  const haptics = new PhoneHaptics();
  haptics.enabled = IS_TOUCH && store.get('haptics', '1') !== '0';
  setHaptics(haptics);
  const air = { up: false };   // lift-off: off the ground with hysteresis, so skids settling don't count
  const audio = new Audio();
  if (kitchen.garden.charm) kitchen.garden.charm.audio = audio; // the radio and the cat
  const debug = new Debug(sim, renderer, scene);
  if (params.get('debug') === '1' || store.get('debug', '0') === '1') debug.enabled = true;

  // ---------------------------------------------------------------- HUD + actions
  let paused = false;
  let started = false;
  const state = { assist: store.get('assist', '1') === '1' };
  // World weight: how slowly the whole world runs (a slower world reads as bigger and heavier).
  const defaultWeight = (1 - CFG.physics.worldSpeed) / 0.6;
  let weight = parseFloat(store.get('weight', String(defaultWeight)));
  if (!(weight >= 0 && weight <= 1)) weight = defaultWeight;
  const speedOf = (w) => 1 - 0.6 * w;
  const requestedSpeed = Number(params.get('worldSpeed'));
  let worldSpeed = params.has('worldSpeed') && Number.isFinite(requestedSpeed) && requestedSpeed >= 0.4 && requestedSpeed <= 1 ? requestedSpeed : speedOf(weight);
  sim.assist = state.assist;
  // Assist-off lift stick: a sprung lever (default) or the old trim-and-hold collective.
  CFG.collective.mode = store.get('collectiveMode', 'spring') === 'hold' ? 'hold' : 'spring';
  const numSetting = (k, d, lo, hi) => { const v = parseFloat(store.get(k, String(d))); return v >= lo && v <= hi ? v : d; };
  const wantView = params.get('view') || store.get('view', 'chase');
  const fp = {
    mode: CAM_IDS.includes(wantView) ? wantView : 'chase',
    fov: numSetting('fpFov', 90, 60, 110),            // horizontal degrees on a landscape screen
    motion: numSetting('fpMotion', 0.5, 0, 1),
    vibration: numSetting('fpVibration', 0.5, 0, 1),
    loadCam: ['auto', 'always', 'off'].includes(store.get('loadCam', 'auto')) ? store.get('loadCam', 'auto') : 'auto',
    lookReturn: store.get('lookReturn', '1') !== '0',  // free look springs back to the front when let go
    crashT: 0, flash: 0, wasLive: false, readT: 0, readText: '',
  };
  // Camera modes beyond chase and cockpit (render/cameraModes.js), the C / L3 cycle and the held GoPro.
  const cam = {
    cycle: (() => { try { const c = JSON.parse(store.get('camCycle', 'null')); const kept = Array.isArray(c) ? CAM_IDS.filter((id) => c.includes(id)) : []; if (kept.length) return kept; } catch { /* ignore */ } return DEFAULT_CYCLE.slice(); })(),
    feel: numSetting('camFeel', 0.5, 0, 1),
    last: fp.mode === 'cockpit' ? 'chase' : fp.mode,   // where 1 returns to from the cockpit
    eff: fp.mode, bolt: false,
    lookRelease: 0, lookSpring: false,   // free look: time left before the spring back, and springing now
    locked: new LockedRig(), boltRig: new BoltRig(),
  };
  const hud = new Hud($('hud'), {
    action: (a, el) => doAction(a, el),
    volume: (v) => { audio.setVolume(v); if (audio.muted && v > 0) audio.setMuted(false); hud.setVolume(audio.volume, audio.muted); },
    setting: (k, v) => {
      if (k === 'quality') { store.set('quality', v); store.set('safeTier', ''); location.reload(); }
      if (k === 'debug') { debug.enabled = v; store.set('debug', v ? '1' : '0'); }
      if (k === 'fpsMeter') { fpsMeter.shown = !!v; store.set('fpsMeter', v ? '1' : '0'); }
      if (k === 'weight') { weight = v; worldSpeed = speedOf(v); store.set('weight', String(v)); }
      if (k === 'fpFov' || k === 'fpMotion' || k === 'fpVibration') { fp[{ fpFov: 'fov', fpMotion: 'motion', fpVibration: 'vibration' }[k]] = v; store.set(k, String(v)); }
      if (k === 'loadCam') { fp.loadCam = v; store.set('loadCam', v); }
      if (k === 'camFeel') { cam.feel = v; store.set('camFeel', String(v)); }
      if (k === 'lookReturn') { fp.lookReturn = !!v; store.set(k, v ? '1' : '0'); }
      if (k.startsWith('cue.')) { depth.set(k.slice(4), v); store.set(k, v ? '1' : '0'); }
      if (k === 'collectiveMode') { CFG.collective.mode = v === 'hold' ? 'hold' : 'spring'; store.set(k, CFG.collective.mode); }
      if (k === 'rotorStrikes') { sim.damage.rotorStrikes = !!v; store.set(k, v ? '1' : '0'); }
      if (k === 'touchLayout') { input.setTouchLayout(v); store.set(k, input.touchLayout); hud.refreshKeys(); }
      if (k === 'touchSize') { input.setTouchLayout(null, v); store.set(k, input.touchSize); }
      if (k === 'batterySaver') { store.set(k, v ? '1' : '0'); fpsCap = v ? 30 : 0; }
      if (k === 'haptics') { haptics.enabled = !!v; store.set(k, v ? '1' : '0'); if (v) haptics.tap(20, { force: true }); }
      if (k === 'fullscreen') { store.set(k, v ? '1' : '0'); setFullscreen(!!v); }
      if (k === 'muted') { audio.setMuted(!!v); hud.setVolume(audio.volume, audio.muted); }
    },
  });
  const flow = new Flow(sim, hud);
  // The guided first flight: offered on first launch, and in the pause menu any time.
  const tutorial = new Tutorial(sim, hud, {
    begin() {
      store.set('lesson', 'seen');
      if (paused) setPaused(false);
      if (hud.modalKind) hud.closeModal();
      input.enabled = true;
      if (sim.aircraft !== 'micro') setAircraft('micro', true); else sim.restartFlight();
      hud.hideCrash();
      sim.assist = true; store.set('assist', '1'); hud.setAssist(true);
      camRig.recenter(sim.heli ? sim.heli.heading() : camRig.yaw);
      if (!IS_TOUCH) hud.toast('Guided first flight: Micro heli, Flight Assist on', 3);   // phones: the card says it, the top is busy
    },
    end(done) {
      if (done) flow.skip();
      else hud.toast('Lesson ended. It is in the pause menu whenever you like', 3);
    },
    ding() {
      audio.ui('select');
      hud.lessonDing();
    },
  });
  bindUi(audio, [$('hud'), hud.modal, $('loading')]);
  { const toast = hud.toast.bind(hud); hud.toast = (text, secs) => { if (text !== hud.toastEl.textContent || !hud.toastEl.classList.contains('show')) audio.ui('toast'); toast(text, secs); }; }
  tuning.worldSpeedHooks = {
    get: () => worldSpeed,
    set: (v) => { hud.h.setting('weight', Math.min(1, Math.max(0, (1 - v) / 0.6))); },
  };
  tuning.onChange(() => { sim.world.gravity = { x: 0, y: -CFG.physics.gravity, z: 0 }; });
  const tuningPanel = new TuningPanel(hud, tuning, {
    aircraft: () => sim.aircraft,
    onClose: () => { hud.closeModal(); if (paused) hud.openPause(pauseOpts()); },
  });

  // Every flight is recorded (inputs, telemetry, everything that moves) and saved to logs/flights via the
  // dev / preview server; the replay viewer plays them back from the snapshots, with notes.
  const flightStore = new FlightStore();
  const recorder = new FlightRecorder(sim, {
    getInput: () => ({ source: input.source, kb: input.kb, gp: input.gp, touch: input.touch, raw: input.pads.raw }),
    settings: () => ({ build: BUILD_ID, view: fp.mode, quality: quality.name, weight, worldSpeed, touchUi: IS_TOUCH, rotorStrikes: sim.damage.rotorStrikes,
      tuning: JSON.parse(tuning.exportText()), physics: structuredClone(CFG), controller: structuredClone({ settings: input.pads.settings, layout: input.pads.layout }) }),
    onFlightEnd: (f) => flightStore.save(f),
  });
  if (params.get('record') === '0') recorder.enabled = false;
  tuning.onChange(() => recorder.recordSettings());
  const replay = new ReplayViewer({
    recorder, store: flightStore, stage: new ReplayStage(view, kitchen, () => [...depth.shadows, depth.line, depth.dot, depth.ring]), camera, cockpit, sim,
    fpSettings: () => ({ ...fp, camFeel: cam.feel }), setLens: (on, zoom, lens) => applyLens(on, zoom, lens),
    onClose: (from) => closeReplay(from),
  });
  const fmtWall = (w) => `${Math.floor(w / 60)}:${String(Math.floor(w % 60)).padStart(2, '0')}`;
  hud.pads = input.pads;
  hud.touchLayoutOf = () => input.touchLayout;
  hud.input = input;
  hud.setAssist(sim.assist);
  hud.setVolume(audio.volume, audio.muted);
  hud.setDevice(IS_TOUCH ? 'touch' : 'keyboard');
  hud.setViewMode(fp.mode);
  input.viewMode = fp.mode;
  if (IS_TOUCH) { document.body.classList.add('touch-ui'); $('touch').classList.remove('hidden'); }

  function setPaused(p, quick = false) {
    if (p === paused || !started || replay.active) return;
    paused = p;
    if (p) input.pads.stopRumble();
    if (p && recorder.current && recorder.current.dirty) flightStore.save(recorder.current);
    audio.suspend(p);
    input.enabled = !p;
    if (!p) hud.closeModal();
    else if (!quick) hud.openPause(pauseOpts());
  }

  // The replay freezes the world (as the pause menu does) and takes over the screen and the controls.
  function openReplay() {
    if (!started || replay.active) return;
    input.pads.stopRumble();
    const from = paused ? 'pause' : 'crash';
    if (!paused) { paused = true; audio.suspend(true); input.enabled = false; }
    hud.closeModal();
    hud.setLoadCam(null);
    cockpit.setPipRect(null, innerWidth, innerHeight);
    replay.open({ from });
  }
  function closeReplay(from) {
    lensKey = '';
    if (from === 'crash' && crashShown) {
      paused = false; audio.suspend(false); input.enabled = true;
      if (input.source === 'gamepad') hud.focusFirst();
    } else hud.openPause(pauseOpts());
  }

  function pauseOpts() { return { lesson: tutorial.active, quality: quality.setting, debug: debug.enabled, fpsMeter: fpsMeter.shown, aircraft: sim.aircraft, weight, view: fp.mode, camCycle: cam.cycle, camFeel: cam.feel, fpFov: fp.fov, fpMotion: fp.motion, fpVibration: fp.vibration, loadCam: fp.loadCam, lookReturn: fp.lookReturn, lookHow: lookHow(), cues: { ...depth.settings }, rotorStrikes: sim.damage.rotorStrikes, collectiveMode: CFG.collective.mode,
    touch: IS_TOUCH, batterySaver: fpsCap === 30, haptics: haptics.supported ? haptics.enabled : null, fullscreen: document.fullscreenEnabled ? !!document.fullscreenElement : null, homeScreenTip: IS_IOS && !navigator.standalone, touchLayout: input.touchLayout, touchSize: input.touchSize, volume: audio.volume, muted: audio.muted }; }

  function inputHow() { return input.source === 'gamepad' || input.source === 'hotas' ? input.source : input.source === 'touch' || IS_TOUCH ? 'touch' : 'keyboard'; }
  // How to look around on the input in use, for the camera toast and the Camera tab.
  function lookHow(how = inputHow()) {
    if (how === 'gamepad') return 'hold L3 + right stick to look';
    if (how === 'hotas') return 'hat to look';
    if (how === 'touch') return 'drag the screen to look';
    return input.mouseFlies ? 'hold Alt or middle mouse to look' : 'drag to look';
  }
  function setView(mode, quiet = false) {
    if (!CAM_IDS.includes(mode)) return;
    if (mode === fp.mode) return;
    const was = fp.mode;
    fp.mode = mode;
    if (mode !== 'cockpit') cam.last = mode;
    store.set('view', mode);
    if (!quiet) audio.ui('view');
    input.viewMode = mode;
    hud.setViewMode(mode);
    if (mode === 'cockpit') {
      fpRig.reset();
      fpRig.lookYaw = fpRig.lookPitch = 0;
    }
    if (mode === 'locked') cam.locked.reset();
    if (mode === 'chase' || was === 'cockpit') camRig.recenter(sim.heli ? sim.heli.heading() : camRig.yaw);
    if (mode === 'chase' || mode === 'locked') input.camOrbit.yaw = input.camOrbit.pitch = input.camOrbit.zoom = 0;
    if (started && input.source === 'gamepad') input.pads.rumble(0, 0.12, 22);   // a click through the grip
    if (started && !quiet) tutorial.noteCamera();
    if (started && !quiet) {
      const how = inputHow();
      const next = how === 'gamepad' ? 'L3: next' : how === 'touch' ? '' : 'C: next';
      hud.toast([CAM_NAME[mode], lookHow(how), next].filter(Boolean).join(' · '), 2.4);
    }
  }
  // Next / previous camera in the player's cycle.
  function cycleView(dir = 1) {
    const list = cam.cycle;
    if (!list.length) return;
    const i = list.indexOf(fp.mode);
    const n = i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
    setView(list[n]);
  }
  function toggleCycle(id) {
    if (!CAM_IDS.includes(id)) return;
    const on = cam.cycle.includes(id);
    if (on && cam.cycle.length <= 1) return;
    cam.cycle = on ? cam.cycle.filter((m) => m !== id) : CAM_IDS.filter((m) => m === id || cam.cycle.includes(m));
    store.set('camCycle', JSON.stringify(cam.cycle));
  }

  const AIRCRAFT_TOASTS = {
    micro: 'Micro heli · Tea bags and milk bucket',
    kmax: 'K-MAX · Find the sugar cubes beside the bowl',
    chinook: 'Chinook · Biscuits and three hooks',
    skycrane: 'Skycrane · Pump and pour milk',
  };
  // A cockpit built after load: compile its shaders now, in the background where the browser can (parallel
  // shader compile), so opening the view later doesn't stall on them.
  function warmCockpit(id) {
    const it = cockpit.interiors[id];
    if (!it) return;
    const was = it.group.visible;
    it.group.visible = true;
    const ready = renderer.compileAsync ? renderer.compileAsync(cockpit.scene, cockpit.camera) : renderer.compile(cockpit.scene, cockpit.camera);
    it.group.visible = was;
    // Once the shaders are ready, one hidden draw of the cabin uploads its meshes (see frame()).
    const upload = () => { cockpitUpload = id; };
    if (ready && ready.then) ready.then(upload, upload); else upload();
  }
  let cockpitUpload = null;
  // A cabin built after load, drawn once before this frame's picture (which covers it completely), so its
  // vertex buffers and textures go up to the GPU now rather than in the first cockpit frame.
  function uploadCockpit(id) {
    const it = cockpit.interiors[id];
    if (!it || it.group.visible || fp.wasLive) return;
    warmEverything(renderer, [it.group], () => {
      const sc = renderer.getScissorTest(), sun = renderer.shadowMap.needsUpdate;
      renderer.setScissorTest(true); renderer.setScissor(0, 0, 1, 1);
      cockpit.render();
      renderer.setScissorTest(sc); renderer.setScissor(0, 0, vw, vh);
      renderer.shadowMap.needsUpdate = sun;   // the world's sun still draws its shadows this frame
    }, false);
  }
  function setAircraft(id, restart = !started) {
    if (!AIRCRAFT_IDS.includes(id) || replay.active) return false;
    if (sim.aircraft === id) { store.set('aircraft', id); return true; }
    const live = !restart && !!sim.heli;
    if (!sim.setAircraft(id, { restart })) {
      const message = `Move into open space for the ${AIRCRAFT_NAMES[id]}`;
      if (hud.modalKind === 'fleet') hud.fleetMessage(message);
      else hud.toast(message);
      return false;
    }
    store.set('aircraft', id);
    input.aircraft = id;
    updatePicker();
    // Its cockpit is built, painted and compiled now, not the first time the view opens (desktops: phones
    // keep their GPU memory for the aircraft in use and paint the panel on first use, as before).
    if (!stepped) { cockpit.prepare(id); warmCockpit(id); }
    hud.hideCrash();
    if (!live) camRig.recenter(sim.heli.heading());
    if (started) hud.toast(AIRCRAFT_TOASTS[id], 1.7);
    return true;
  }

  let fleetFromPause = false;
  function chooseAircraft(focusId) {
    if (!started || replay.active || (hud.modalKind && hud.modalKind !== 'pause')) return;
    fleetFromPause = paused;
    if (!paused) setPaused(true, true);
    hud.openFleet(sim, focusId);
  }

  function closeFleet() {
    if (fleetFromPause) hud.openPause(pauseOpts());
    else setPaused(false);
  }

  function requestAircraft(id) {
    // Cycling or a shortcut must never drop something without warning.
    if (id !== sim.aircraft && sim.heli && sim.switchLoad(id).drop) {
      chooseAircraft(id);
      return;
    }
    const changed = setAircraft(id);
    if (paused && hud.modalKind === 'pause') {
      if (changed) hud.openPause(pauseOpts());
      else {
        chooseAircraft(id);
        hud.fleetMessage(`Move into open space for the ${AIRCRAFT_NAMES[id]}`);
      }
    }
  }

  function doAction(a, el) {
    if (a.startsWith('tune') && hud.modalKind === 'tuning' && tuningPanel.action(a, el)) return;
    switch (a) {
      case 'tuning': tuningPanel.open(); break;
      case 'fleet': chooseAircraft(); break;
      case 'closefleet': closeFleet(); break;
      case 'fly': {
        if (hud.modalKind !== 'fleet') break;
        if (el.dataset.id === sim.aircraft) closeFleet();
        else if (setAircraft(el.dataset.id)) setPaused(false);
        break;
      }
      case 'aircraft': {
        const id = el?.dataset?.id || AIRCRAFT_IDS[(AIRCRAFT_IDS.indexOf(sim.aircraft) + 1) % AIRCRAFT_IDS.length];
        requestAircraft(id);
        break;
      }
      case 'attach': {
        if (paused) break;
        const job = flow.switchOffer();
        if (job) requestAircraft(job.id);
        else sim.toggleAttach();
        break;
      }
      case 'replay': openReplay(); break;
      case 'mark': {
        const n = paused ? null : recorder.addNote({ tag: 'mark', source: 'flight' });
        if (n) hud.toast(`Marked ${fmtWall(n.wall)}. Describe it later in Pause → Flight replay`, 2.2);
        break;
      }
      case 'markNow': {
        // From the touch pause menu: the moment you paused.
        const n = recorder.addNote({ tag: 'mark', source: 'flight' });
        setPaused(false);
        if (n) hud.toast(`Marked ${fmtWall(n.wall)}. Describe it later in Pause → Flight replay`, 2.2);
        break;
      }
      case 'salvo': {
        const r = paused ? null : sim.milk.salvo();
        const T = { salvo: 'Salvo! Doors latched open', latched: 'Valve latched open', closed: 'Closed', empty: 'Nothing to drop: fill up first' };
        if (r && T[r]) hud.toast(T[r], 1.6);
        break;
      }
      case 'autofill': {
        const r = paused ? null : sim.milk.autoFill();
        if (r === 'started') hud.toast('Auto-fill: lowering the snorkel', 1.8);
        else if (r === 'cancelled') hud.toast('Auto-fill off', 1.4);
        break;
      }
      case 'view':
        // L3 tap, the touch camera button and the HUD button step through the cycle; menu rows name a mode.
        if (el && el.dataset && el.dataset.id) setView(el.dataset.id); else cycleView(1);
        if (paused) hud.openPause(pauseOpts());
        break;
      case 'camNext': cycleView(1); if (paused) hud.openPause(pauseOpts()); break;
      case 'camPrev': cycleView(-1); if (paused) hud.openPause(pauseOpts()); break;
      case 'cockpit':
        setView(fp.mode === 'cockpit' ? (cam.last || 'chase') : 'cockpit');
        if (paused) hud.openPause(pauseOpts());
        break;
      case 'camcycle': toggleCycle(el && el.dataset ? el.dataset.id : ''); if (paused) hud.openPause(pauseOpts()); break;
      case 'assist':
        sim.assist = !sim.assist; store.set('assist', sim.assist ? '1' : '0');
        hud.setAssist(sim.assist); flow.noteAssistToggled();
        hud.toast(sim.assist ? 'Flight Assist on: neutral stick levels the heli' : 'Flight Assist off: you hold the attitude now');
        break;
      case 'restart': if (paused) setPaused(false); sim.restartFlight(); hud.hideCrash(); break;
      case 'reset': if (paused) setPaused(false); sim.resetSandbox(); hud.hideCrash(); camRig.recenter(0); break;
      case 'recenter': camRig.recenter(sim.heli ? sim.heli.heading() : camRig.yaw); input.camOrbit.yaw = input.camOrbit.pitch = input.camOrbit.zoom = 0; fpRig.recenter(); break;
      case 'fullscreen': { const on = !document.fullscreenElement; store.set('fullscreen', on ? '1' : '0'); setFullscreen(on); break; }
      case 'pause': setPaused(!paused); break;
      case 'resume': setPaused(false); break;
      case 'help': if (hud.modalKind === 'help') hud.closeModal(); else { hud.openHelp(); } break;
      case 'closehelp': hud.closeModal(); if (paused) hud.openPause(pauseOpts()); break;
      case 'pausetab': hud.setPauseTab(el.dataset.tab); break;
      case 'helptab': hud.setHelpTab(el.dataset.tab); break;
      case 'ctltab': hud.setCtlTab(el.dataset.tab); break;
      case 'mute': audio.setMuted(!audio.muted); hud.setVolume(audio.volume, audio.muted); break;
      case 'debug': debug.enabled = !debug.enabled; store.set('debug', debug.enabled ? '1' : '0'); break;
      case 'fpsmeter': fpsMeter.shown = !fpsMeter.shown; store.set('fpsMeter', fpsMeter.shown ? '1' : '0'); break;
      case 'skiphints': flow.skip(); break;
      case 'endlesson': tutorial.end(false); break;
      case 'tutorial':
        if (tutorial.active) { tutorial.end(false); if (paused) setPaused(false); } else tutorial.start();
        break;
      case 'lessonno': store.set('lesson', 'seen'); hud.closeModal(); input.enabled = true; break;
      case 'resethints': flow.replay(); setPaused(false); break;
      case 'controller': hud.openController(input.pads); break;
      case 'closecontroller':
        input.cancelKbCapture();
        input.hotas.cancelTeach(); input.hotas.cancelCapture();
        input.pads.cancelWizard();
        if (input.pads.capture) input.pads.cancelCapture();
        hud.closeModal();
        if (paused) hud.openPause(pauseOpts());
        break;
      case 'padbind':
        if (!input.pads.startWizard((v) => hud.showWizard(v))) hud.toast('Press any button on your controller first so the browser can see it');
        break;
      case 'wizskip': input.pads.skipWizardStep(); break;
      case 'wizcancel': input.pads.cancelWizard(); hud.showWizard(null); break;
      case 'padreset': { const g = input.pads.active(); if (g) { input.pads.resetBinding(g); hud.toast('Pad wiring reset to the standard layout'); } break; }
      case 'padrumble': if (input.pads.canRumble()) input.pads.rumble(0.9, 0.6, 350); else hud.toast('This controller does not report rumble support to the browser'); break;
      default:
        if (a.startsWith('fly:')) requestAircraft(AIRCRAFT_IDS[Number(a.slice(4)) - 1]);
        else if (a.startsWith('cam:')) { setView(a.slice(4)); if (paused) hud.openPause(pauseOpts()); }
        break;
    }
  }

  // Back button in menus: close the innermost panel.
  function back() {
    if (input.kbCapture) { input.cancelKbCapture(); return; }
    if (input.hotas.teach || input.hotas.capture) { input.hotas.cancelTeach(); input.hotas.cancelCapture(); return; }
    if (input.pads.capture) { input.pads.cancelCapture(); return; }
    if (input.pads.wizard) { doAction('wizcancel'); return; }
    if (hud.modalKind === 'fleet') closeFleet();
    else if (hud.modalKind === 'tuning') tuningPanel.close();
    else if (hud.modalKind === 'controller') doAction('closecontroller');
    else if (hud.modalKind === 'help') doAction('closehelp');
    else if (hud.modalKind === 'lesson') doAction('lessonno');
    else if (paused) setPaused(false);
  }

  // Pause safely on focus loss.
  window.addEventListener('blur', () => setPaused(true));
  document.addEventListener('visibilitychange', () => { if (document.hidden) setPaused(true); });

  // ---------------------------------------------------------------- resize / dynamic resolution
  let dpr = Math.min(devicePixelRatio || 1, quality.dprCap);
  let dprScale = 1;
  function resize() {
    const w = innerWidth, h = innerHeight;
    vw = w; vh = h;
    const base = quality.software ? Math.min(dpr, Math.sqrt(SOFTWARE_PIXELS / (w * h))) : dpr;
    renderer.setPixelRatio(base * dprScale);
    renderer.setSize(w, h, false);
    lensKey = '';
    stickTop = 0;
    applyLens(lensFp);
    post.setSize(w, h);
  }

  // Camera lens: the chase view, or the pilot's eye (wider, with a near plane of a couple of
  // millimetres so the rotor mast and skids just outside the cabin still draw).
  let lensKey = '', lensFp = false;
  // Vertical field of view for a horizontal one on a landscape screen (portrait keeps the landscape height).
  const vfov = (hdeg, aspect) => THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(hdeg) / 2) / Math.max(aspect, 1.25)));
  const lensLast = { f: 0, near: 0, w: 0, h: 0, pr: 0 };
  function applyLens(cockpitView, zoom = fpRig.fovZoom, custom = null) {
    const w = vw, h = vh, aspect = w / h;
    let fov, near;
    if (custom) {
      fov = THREE.MathUtils.clamp(custom.fov, 5, 120);
      near = custom.near;
    } else if (cockpitView) {
      const hf = THREE.MathUtils.degToRad(fp.fov);
      fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(hf / 2) / Math.max(aspect, 1.25))) + zoom;
      fov = THREE.MathUtils.clamp(fov, 22, 100);
      near = (SEATS[sim.aircraft] || SEATS.micro).near;
    } else {
      // Narrow/portrait screens: widen the view so the bag stays in frame.
      fov = aspect < 1 ? 62 : CFG.camera.fov;
      near = 0.01;
    }
    lensFp = !!cockpitView && !custom;
    // Compared as numbers (this runs every frame; building a key string each time showed up in profiles).
    const L = lensLast, pr = renderer.getPixelRatio(), f100 = Math.round(fov * 100);
    if (lensKey && L.f === f100 && L.near === near && L.w === w && L.h === h && L.pr === pr) return;
    lensKey = 'set';
    L.f = f100; L.near = near; L.w = w; L.h = h; L.pr = pr;
    camera.fov = fov; camera.near = near; camera.aspect = aspect;
    camera.updateProjectionMatrix();
    cockpit.setAspect(aspect, fov);
    view.setParticleScale(h * renderer.getPixelRatio(), fov);
  }

  let stickTop = 0;
  // Hook-camera inset: bottom right on desktop, top centre on touch screens.
  function pipRect() {
    const w = vw, h = vh;
    if (IS_TOUCH) {
      // Top centre: the corners belong to the assist and view buttons, the bottom to the sticks.
      if (!stickTop) { const z = document.querySelector('.stick-zone'); stickTop = z ? z.getBoundingClientRect().top : h * 0.42; }
      const s = Math.round(Math.max(72, Math.min(h * 0.28, w * 0.2, 200, stickTop - 20)));
      return { x: Math.round((w - s) / 2), y: 10, s, top: true };
    }
    const s = Math.round(Math.min(h * 0.3, w * 0.24, 300));
    return { x: w - s - 18, y: h - s - 18, s };
  }

  // What the hook camera is looking at, in words: height of the lowest load over what is below it.
  // Height of a point over the liquid, table or floor below it.
  function heightOver(x, y, z) {
    for (const v of sim.milk.vessels) if (Math.hypot(x - v.x, z - v.z) < v.rIn && y > v.waterY) return { d: y - v.waterY, what: v.isBowl ? 'milk' : 'tea' };
    const hit = sim.world.castRay(new RAPIER.Ray({ x, y: y - 0.002, z }, { x: 0, y: -1, z: 0 }), 1.5, true, undefined, GROUPS.queryWorld);
    if (!hit) return null;
    const gy = y - 0.002 - hit.timeOfImpact;
    return { d: y - gy, what: gy < -0.3 ? 'floor' : 'table' };
  }

  function loadReadout() {
    const hh = sim.heli;
    if (sim.sugar.active) {
      if (sim.sugar.candidate()) return 'Cube in reach';
      const p = sim.sugar.tip, o = heightOver(p.x, p.y - 0.008, p.z);
      const name = sim.sugar.held ? 'Cube' : 'Tongs';
      return o ? `${name} · ${Math.max(0, o.d * 100).toFixed(1)} cm above ${o.what}` : name;
    }
    if (hh && hh.type === 'skycrane' && hh.tank) {
      // The skycrane's camera watches the snorkel and belly doors: tank level and where the intake is.
      const TK = hh.tank, hose = hh.hose;
      const tank = `Tank ${Math.round(100 * TK.vol / TK.capacity)}%`;
      if (TK.doors > 0.02 && TK.vol > 0) return `${tank} · doors open`;
      if (hose.submerged) return `${tank} · intake in ${hose.submerged.isBowl ? 'milk' : 'tea'}${TK.pumping ? ' · pumping' : ''}`;
      const o = heightOver(hose.headWorld.x, hose.headWorld.y - 0.003, hose.headWorld.z);
      return o ? `${tank} · intake ${(o.d * 100).toFixed(1)} cm above ${o.what}` : tank;
    }
    const c = sim.carriedCargo();
    if (!c.length) return sim.attachCandidate() ? 'Loop in reach' : 'No load';
    const bk = sim.milk.bucket;
    let low = c[0];
    for (const b of c) if (b.pos.y < low.pos.y) low = b;
    const isB = low === bk;
    const name = isB ? 'Bucket' : 'Bag';
    const fill = isB ? ` · ${Math.round(low.fill * 100)}%` : '';
    if (low.immersion > 0.03) return isB ? `Bucket dipping${fill}` : `Bag in tea · ${Math.round(Math.min(1, low.immersion) * 100)}%`;
    const bottom = low.pos.y - (isB ? 0.016 : 0.03);
    let y = null, what = 'table';
    for (const cup of sim.cups) if (Math.hypot(low.pos.x - cup.x, low.pos.z - cup.z) < cup.rIn && bottom > cup.waterY) { y = cup.waterY; what = 'tea'; }
    if (y === null) {
      const y0 = bottom - 0.002;
      const hit = sim.world.castRay(new RAPIER.Ray({ x: low.pos.x, y: y0, z: low.pos.z }, { x: 0, y: -1, z: 0 }), 1.5, true, undefined, GROUPS.queryWorld);
      if (!hit) return `${name} over the floor${fill}`;
      y = y0 - hit.timeOfImpact;
      if (y < -0.3) what = 'floor';
    }
    return `${name} ${Math.max(0, (bottom - y) * 100).toFixed(1)} cm above ${what}${fill}`;
  }
  addEventListener('resize', resize);
  resize();

  // ---------------------------------------------------------------- start gate (audio unlock)
  const startBtn = $('start-btn');
  const picker = $('aircraft-pick');
  for (const b of picker.querySelectorAll('[data-aircraft]')) b.insertAdjacentHTML('afterbegin', AIRCRAFT_ICONS[b.dataset.aircraft]);
  function updatePicker() {
    hud.setAircraft(sim.aircraft);
    document.body.classList.toggle('sugar-run', sim.aircraft === 'kmax');
    for (const b of picker.querySelectorAll('button')) {
      const on = b.dataset.aircraft === sim.aircraft;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  }
  picker.addEventListener('click', (e) => {
    const b = e.target.closest('[data-aircraft]');
    if (b) setAircraft(b.dataset.aircraft);
  });
  // Keys on a focused picker button choose, they don't start the flight.
  picker.addEventListener('keydown', (e) => {
    if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); e.stopPropagation(); const b = e.target.closest('[data-aircraft]'); if (b) setAircraft(b.dataset.aircraft); }
    else if (e.code.startsWith('Arrow')) { e.stopPropagation(); }
  });
  updatePicker();
  picker.classList.remove('hidden');
  startBtn.classList.remove('hidden');
  $('start-hint').classList.remove('hidden');
  $('load-status').textContent = `Loaded in ${((performance.now() - t0) / 1000).toFixed(1)} s`;
  console.info(`[Helicoptea] ready in ${(performance.now() - t0).toFixed(0)} ms | quality ${quality.name} (${quality.setting}${quality.software ? ', software renderer' : ''}) | dpr ${dpr.toFixed(2)} | ${debug.gpuName()} | Rapier ${RAPIER.version ? RAPIER.version() : ''}`);
  const gpuBudget = () => gpuEstimate(renderer, [scene, cockpit.scene], [post.target, post.ao?.gtaoRenderTarget, post.ao?.pdRenderTarget, post.depthAO ? null : post.ao?.normalRenderTarget, loadCam.rt]);
  const gpu = gpuBudget();
  console.info(`[Helicoptea] GPU memory ~${gpu.totalMB} MB (textures ${gpu.texturesMB}, shadows ${gpu.shadowsMB}, targets ${gpu.targetsMB}, screen ${gpu.screenMB}) | ${gpu.programs} programs${quality.fallback ? ' | lighter graphics after an earlier crash' : ''}`);
  if (IS_TOUCH && gpu.overBudget) console.warn(`[Helicoptea] over the phone GPU budget: ~${gpu.totalMB} of ${gpu.budgetMB} MB`);
  if (quality.fallback) $('load-status').textContent += quality.safe ? ' · safe mode after a crash: just the house and garden (Settings > Quality to go back)' : ' · lighter graphics after a crash (Settings > Quality)';
  // The crash guard's mark (see the quality section) is cleared once a flight has run for a minute, or when
  // the page is put away or closed normally: a tab killed after that is not taken as this game's crash.
  const settled = () => store.set('booting', '');
  addEventListener('pagehide', settled);
  document.addEventListener('visibilitychange', () => { if (document.hidden) settled(); });
  // iPhone Safari: no page zoom from a pinch or a double-tap on the controls, and no long-press menu.
  if (IS_TOUCH) {
    for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
    document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });
    addEventListener('contextmenu', (e) => e.preventDefault());
  }
  const fsSync = () => {
    hud.setFullscreen(IS_TOUCH && document.fullscreenEnabled, !!document.fullscreenElement);
    if (paused && hud.modalKind === 'pause') hud.openPause(pauseOpts());
  };
  document.addEventListener('fullscreenchange', fsSync);
  fsSync();
  function wantFullscreen() { return !navigator.webdriver && (params.get('fs') || store.get('fullscreen', '1')) !== '0'; }
  function setFullscreen(on) {
    const d = document, el = d.documentElement;
    try {
      if (on && !d.fullscreenElement && el.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
      else if (!on && d.fullscreenElement) d.exitFullscreen().catch(() => {});
    } catch { /* not allowed here */ }
  }
  const begin = () => {
    if (started) return;
    started = true;
    setTimeout(settled, 60000);
    breadcrumb('Start tapped');
    setTimeout(() => breadcrumb('Flying for 5 s'), 5000);
    setTimeout(() => breadcrumb('Flying for 30 s'), 30000);
    // Phones: the start tap is the gesture that may hide the browser's bars (Android; iPhone Safari can't,
    // but Add to Home Screen opens the game full screen anyway).
    if (IS_TOUCH && wantFullscreen()) setFullscreen(true);
    audio.unlock();
    audio.ui('start');
    // Browsers don't count a gamepad press as a gesture that may start audio, so a controller-only start
    // stays silent. Keep saying so until a click or key press unlocks it (a 5 s toast was easy to miss).
    const soundWait = setInterval(() => {
      if (audio.ctx && audio.ctx.state === 'running') { clearInterval(soundWait); return; }
      const busy = hud.toastEl.classList.contains('show') && !hud.toastEl.textContent.startsWith('Sound is waiting');
      if (!paused && !document.hidden && audio.ctx && !busy) hud.toast('Sound is waiting for a click or key press (browsers ignore controllers here)', 1.5);
    }, 400);
    $('loading').classList.add('fade');
    setTimeout(() => $('loading').classList.remove('show'), 500);
    $('hud').classList.remove('hidden');
    removeEventListener('keydown', keyStart);
    // First launch offers the guided flight (automated test runs only when asked: ?lesson=offer).
    const lesson = params.get('lesson');
    if (lesson === '1') tutorial.start();
    else if (lesson === 'offer' || (store.get('lesson', '') !== 'seen' && !navigator.webdriver && lesson !== '0')) {
      hud.openLesson();
      input.enabled = false;
      if (input.source === 'gamepad') hud.focusFirst();   // keys: a Space keyup on a focused button would pick it
    }
  };
  // Recover autoplay denial or a later browser/OS interruption on a real gesture.
  // Keep the listener: a one-shot retry can fail or be followed by another interruption.
  // A menu click must never wake intentionally paused audio.
  const wakeAudio = () => { if (started && !paused && !document.hidden) audio.unlock(); };
  addEventListener('pointerdown', wakeAudio);
  // iPhone Safari only lets audio start from the end of a touch (or a click), not its start.
  addEventListener('touchend', wakeAudio);
  addEventListener('click', wakeAudio);
  addEventListener('keydown', wakeAudio);
  const keyStart = (e) => { if (e.code === 'Tab' || picker.contains(document.activeElement)) return; begin(); };
  startBtn.addEventListener('click', begin);
  addEventListener('keydown', keyStart);
  startBtn.focus();

  // ---------------------------------------------------------------- camera helpers
  // The GoPro's overlay: REC, a running clock and a ring where the lowest load will land if lowered now.
  const boltState = { t: 0, readT: 0, text: '' };
  function boltOverlay(on, dt) {
    if (!on) { if (boltState.t) { boltState.t = 0; hud.setBolt(null); } return; }
    boltState.t += dt;
    const hh = sim.heli;
    const c = sim.carriedCargo();
    let p = null;
    if (c.length) { p = c[0].pos; for (const b of c) if (b.pos.y < p.y) p = b.pos; } else if (sim.sugar.active) p = sim.sugar.tip;
    else if (hh.type === 'skycrane' && hh.hose && hh.hose.length > 0.03) p = hh.hose.headWorld;
    else p = hh.hookWorlds[hh.hookWorlds.length === 3 ? 1 : 0];
    let ring = null;
    if (p) {
      const hit = sim.world.castRay(new RAPIER.Ray({ x: p.x, y: p.y - 0.035, z: p.z }, { x: 0, y: -1, z: 0 }), 1.6, true, undefined, GROUPS.queryWorld);
      let gy = hit ? p.y - 0.035 - hit.timeOfImpact : null;
      for (const v of sim.milk.vessels) if (Math.hypot(p.x - v.x, p.z - v.z) < v.rIn && p.y > v.waterY) gy = Math.max(gy ?? -9, v.waterY);
      if (gy !== null) {
        tmp.set(p.x, gy, p.z).project(camera);
        if (tmp.z < 1 && Math.abs(tmp.x) < 1.2 && Math.abs(tmp.y) < 1.2) ring = { x: (tmp.x * 0.5 + 0.5) * vw, y: (-tmp.y * 0.5 + 0.5) * vh };
      }
    }
    boltState.readT -= dt;
    if (boltState.readT <= 0) { boltState.readT = 0.1; boltState.text = loadReadout(); }
    hud.setBolt({ t: boltState.t, ring, text: boltState.text, mount: { micro: 'RIGHT SKID', chinook: 'RIGHT SPONSON', skycrane: 'TANK RAIL', kmax: 'RIGHT STRUT' }[hh.type] || 'MOUNT' });
  }

  // ---------------------------------------------------------------- main loop
  const dt = sim.dt;
  // A software renderer may only manage 10-20 fps: let the simulation catch up twice as far per frame
  // there, so the world keeps its real speed instead of slowing down with the picture.
  const maxSteps = CFG.physics.maxStepsPerFrame * (quality.software ? 2 : 1);
  let acc = 0;
  let last = performance.now();
  let frameEMA = 16.7;
  let lowFrames = 0, highFrames = 0;
  // ?fps=30 caps rendering for tests; on phones Pause → Battery saver caps it at 30 (physics stays at 240 Hz).
  let fpsCap = parseFloat(params.get('fps')) || (IS_TOUCH && store.get('batterySaver', '0') === '1' ? 30 : 0);
  const dynRes = params.get('dynres') !== '0';
  let lastRender = 0;
  let crashShown = false;
  let renderedFrames = 0;
  // A crash plays out in a moment of slow motion (the replay keeps it). ?stage=tail (or rotor, wear, dunk,
  // rollover, impact, fall) stages that crash shortly after each start, for trying them by hand.
  const cinema = new CrashCinema();
  const stageKind = STAGES.includes(params.get('stage')) ? params.get('stage') : null;
  let stageT = stageKind ? 1.2 : -1;
  const camTarget = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const perf = new FrameStats(renderer.getContext());
  let lastFrameAt = 0;
  const fpsMeter = new FpsMeter($('hud'), perf);
  fpsMeter.shown = params.get('fpsmeter') === '1' || store.get('fpsMeter', '0') === '1';

  const freeCam = { on: false, pos: new THREE.Vector3(), look: new THREE.Vector3() };
  function frame(now) {
    requestAnimationFrame(frame);
    if (fatal) return;
    // Set for this frame's callback only: an error escaping it is reported before the microtask runs.
    inFrame = true;
    queueMicrotask(() => { inFrame = false; });
    if (fpsCap && now - lastRender < 1000 / fpsCap - 1) return;
    lastRender = now;
    const cpu0 = performance.now();
    if (lastFrameAt) { perf.frame(now - lastFrameAt, 0); fpsMeter.frame(now - lastFrameAt); }
    lastFrameAt = now;
    const frameDt = Math.min((now - last) / 1000, CFG.physics.maxFrameDt);
    last = now;

    // The gamepad drives menus whenever one is showing (start screen, pause, help, settings, crash).
    input.menuMode = !started || hud.modalKind !== null || crashShown || replay.active;
    input.aircraft = sim.aircraft;
    input.assist = sim.assist;
    input.pads.triggerMode = sim.aircraft === 'skycrane' ? 'tank' : 'collective';
    const ctl = tuning.shapeCtl(input.update(frameDt)); // board deadzone/expo/rates, after the bindings
    for (const a of input.takeActions()) {
      if (replay.active) continue;   // the viewer reads keys and the pad itself
      if (a.startsWith('nav-')) { hud.nav(a.slice(4)); continue; }
      if (a.startsWith('tab-')) { hud.stepTab(a === 'tab-next' ? 1 : -1); continue; }
      if (a === 'confirm') { if (!hud.confirm() && !started) begin(); continue; }
      if (a === 'back') { if (started) back(); continue; }
      if (a === 'padLost') { if (started && input.source === 'gamepad') setPaused(true); continue; }
      if (!started) continue;
      if (hud.modalKind === 'fleet') {
        if (a === 'pause' || a === 'fleet') closeFleet();
        continue;
      }
      if (a === 'fleet' && hud.modalKind === 'pause') { chooseAircraft(); continue; }
      if (a === 'pause' && !paused && (hud.modalKind === 'help' || hud.modalKind === 'controller')) { back(); continue; }
      if (a === 'pause' && hud.modalKind === 'tuning') { back(); continue; } // Esc leaves the board for the pause menu
      if (paused && !['pause', 'resume', 'help', 'mute', 'debug', 'fpsmeter', 'restart', 'reset', 'view', 'cockpit', 'camNext', 'camPrev'].includes(a) && !a.startsWith('cam:')) { if (a === 'attach') setPaused(false); continue; }
      doAction(a);
    }
    for (const n of input.takeNotices()) hud.toast(n);
    hud.setDevice(input.source);
    document.body.classList.toggle('pad-nav', input.source === 'gamepad');
    hud.updateController();
    hud.setMouse(input.mouseView(), started && !paused && !input.menuMode);

    if (replay.active) { replayFrame(frameDt); return; }

    // Fixed-step simulation with capped catch-up.
    let steps = 0;
    if (started && !paused) cinema.update(frameDt);
    const runSpeed = worldSpeed * cinema.scale;
    recorder.worldSpeed = runSpeed;
    if (stageT > 0 && started && !paused && sim.state === 'flying' && (stageT -= frameDt) <= 0) {
      const what = stageCrash(sim, stageKind);
      if (what) hud.toast(what, 3);
    }
    const tPhys = performance.now();
    if (started && !paused) {
      acc += frameDt * runSpeed;
      while (acc >= dt && steps < maxSteps) {
        sim.step(ctl);
        recorder.afterStep(ctl);
        acc -= dt;
        steps++;
      }
      if (steps === maxSteps) acc = Math.min(acc, dt);
    }
    const physMs = performance.now() - tPhys;
    const alpha = acc / dt;

    const events = sim.drainEvents();
    recorder.frameEnd();
    view.handleEvents(events, camera, camRig);
    if (fp.wasLive) for (const e of events) fpRig.kick(e, fp.motion);
    flow.handleEvents(events);
    tutorial.handleEvents(events);
    audio.setListener(camera); // last frame's camera: events are placed (pan, distance) relative to it
    audio.handleEvents(events);
    for (const e of events) {
      if (e.type === 'crash') {
        hud.showCrash(crashMessage(e), crashTitle(e));
        cinema.crash(e);
        crashShown = true;
        // From the cockpit: a moment of violent shake and flash in the seat, then out to the wreck.
        if (fp.wasLive) { fp.crashT = 0.42; fp.flash = 1; }
        if (input.source === 'gamepad') hud.focusFirst();
      }
      if (e.type === 'sugarGrab') hud.toast('Got one! Lift gently', 1.5);
      if (e.type === 'sugarDrop' && e.reason === 'slip') hud.toast('The cube slipped! Ease off sooner', 2);
      if (e.type === 'sugarSplash') hud.toast(`Plonk! Sugar dissolving in ${e.cup.name}`, 2);
      if (e.type === 'rotorShatter') cinema.strike(0.5);
      if (e.type === 'tailStrike') { cinema.strike(0.3); hud.toast('Tail rotor gone: lower the collective to slow the spin', 3.5); }
      if (e.type === 'restart') { if (stageKind) stageT = 1.2; cinema.reset(); crashShown = false; hud.hideCrash(); fp.crashT = 0; fpRig.reset(); fpRig.lookYaw = fpRig.lookPitch = 0; }
      if (e.type === 'autoFill') hud.toast({ pump: 'Intake in: pumping', up: e.full ? 'Tank full: reeling in' : 'Source dry: reeling in', done: 'Snorkel stowed' }[e.phase], 1.6);
    }
    if (input.source === 'touch' && haptics.enabled) {
      const hh = sim.state === 'flying' ? sim.heli : null;
      if (hh) {
        const c = hh.grounded ? 0 : hh.skidClearance;
        if (!air.up && c > 0.008) { air.up = true; hapticForEvent(haptics, { type: 'liftoff' }); }
        else if (air.up && c < 0.003) air.up = false;
      } else air.up = false;
      for (const e of events) hapticForEvent(haptics, e);
    }
    // Rumble as physical feedback (only when flying with a controller).
    if (input.source === 'gamepad') {
      for (const e of events) {
        if (e.type === 'crash') input.pads.rumble(1, 0.8, 450, 3);
        else if (e.type === 'bump') input.pads.rumble(Math.min(0.6, e.dv * 0.5), 0.3, 90);
        else if (e.type === 'attach' || e.type === 'sugarGrab') input.pads.rumble(0, 0.35, 50);
        else if (e.type === 'release' || e.type === 'sugarDrop') input.pads.rumble(0, 0.25, 40);
        else if (e.type === 'splash' || e.type === 'sugarSplash' || e.type === 'bucketSplash') input.pads.rumble(0.1, Math.min(0.5, 0.15 + e.speed * 0.4), 90);
        else if (e.type === 'rotorTick') input.pads.rumble(e.harmless ? 0.05 : 0.25, e.harmless ? 0.1 : 0.4, 30);
        else if (e.type === 'rotorShatter') input.pads.rumble(0.9, 1, 320, 2);
        else if (e.type === 'tailStrike') input.pads.rumble(0.4, 0.8, 200, 2);
        else if (e.type === 'touchdown') input.pads.rumble(Math.min(0.7, e.speed * 0.9), 0.2, 80);
        else if (e.type === 'scrape') input.pads.rumble(0.05, Math.min(0.35, e.speed * 0.5), 60);
        else if (e.type === 'snatch') input.pads.rumble(Math.min(0.5, e.speed * 0.5), 0.3, 60);
      }
    }

    // Camera.
    const rd = started && !paused ? frameDt : 0;
    view.update(alpha, rd * runSpeed, camera); // world effects share the world's clock (slow motion too)
    const heading = sim.heli ? sim.heli.heading() : camRig.yaw;
    camRig.sizeScale += (({ chinook: 1.45, skycrane: 1.55, kmax: 1.22 }[sim.aircraft] || 1) - camRig.sizeScale) * Math.min(1, rd * 3);
    const look = input.takeLook();
    // Free look springs back to the front once every look control is let go, after a beat so a quick
    // re-grab carries on from where it was (Camera tab: Look springs back).
    if (input.lookHeld()) { cam.lookRelease = 0.25; cam.lookSpring = false; }
    else if (cam.lookRelease > 0 && (cam.lookRelease -= rd) <= 0 && fp.lookReturn) { cam.lookSpring = true; fpRig.springBack(); }
    const orbit = input.camOrbit;
    orbit.pitch = THREE.MathUtils.clamp(orbit.pitch, -0.35, 0.7);
    if (cam.lookSpring) {
      const k = Math.exp(-rd * 6);
      orbit.yaw = Math.atan2(Math.sin(orbit.yaw), Math.cos(orbit.yaw)) * k; orbit.pitch *= k;
      if (Math.abs(orbit.yaw) + Math.abs(orbit.pitch) < 2e-3) { orbit.yaw = orbit.pitch = 0; cam.lookSpring = false; }
    }
    if (fp.crashT > 0) fp.crashT -= frameDt;
    // The held GoPro overrides whatever mode is selected, while there is an airframe to bolt it to.
    cam.bolt = started && !paused && !!sim.heli && !!input.ctl.boltCam;
    const mode = cam.bolt ? 'bolt' : fp.mode;
    const fpView = started && mode === 'cockpit' && cockpit.has(sim.aircraft) && (!!sim.heli || fp.crashT > 0);
    const fpLive = fpView && !!sim.heli;
    const wd = rd * runSpeed;   // the rigs feel the world's clock, slow motion included
    // Rigid rigs need an airframe; after a crash they hand over to the chase camera.
    let rig = null;
    if (!fpView && started && sim.heli) {
      const hh = sim.heli, carrying = !!sim.sugar.held || sim.carriedCargo().length > 0;
      if (mode === 'bolt') rig = cam.boltRig.update(wd, hh, view.heliPos, view.heliQuat, hh.type, fp.vibration);
      else if (mode === 'locked') rig = cam.locked.update(wd, hh, view.heliPos, view.heliQuat, hh.type, camRig.sizeScale, cam.feel, carrying, sim, orbit);
    }
    cam.eff = fpView ? 'cockpit' : rig ? mode : 'chase';
    if (fpView) {
      if (!lensFp) fpRig.reset();
      fpRig.addLook(look.yaw, look.pitch);
      fpRig.fovZoom = THREE.MathUtils.clamp(fpRig.fovZoom + look.zoom, -45, 15);
      view.setFirstPerson(fpLive);
      fpRig.update(wd, sim.heli, view.heliPos, view.heliQuat, fp, camRig.shake);
      camRig.shake *= Math.exp(-Math.max(rd, 1e-4) * 5);
      fpRig.apply(camera, cockpit.camera);
      applyLens(true);
      cockpit.update(rd, sim.heli, sim, view.heliQuat, gearDrop(sim.aircraft), true);
      camTarget.copy(view.focusPoint());
    } else if (rig) {
      view.setFirstPerson(false);
      camera.position.copy(rig.pos);
      camera.quaternion.copy(rig.quat);
      // Crash and bump shake reaches the hard mounts too.
      if (camRig.shake > 0.0001) {
        const s = camRig.shake * 0.25 * camRig.sizeScale, t = performance.now() / 1000;
        camera.position.x += Math.sin(t * 53) * s; camera.position.y += Math.sin(t * 61 + 1.3) * s * 0.7; camera.position.z += Math.sin(t * 47 + 2.1) * s;
      }
      camRig.shake *= Math.exp(-Math.max(rd, 1e-4) * 5);
      const aspect = vw / vh;
      const lens = mode === 'bolt' ? { fov: Math.min(100, vfov(122, aspect)), near: 0.0015 }
        : mode === 'locked' ? { fov: (aspect < 1 ? 66 : 58) + cam.locked.fovKick, near: 0.004 }
          : { fov: aspect < 1 ? 62 : CFG.camera.fov, near: 0.01 };
      applyLens(false, 0, lens);
      camTarget.copy(view.focusPoint());
    } else {
      view.setFirstPerson(false);
      applyLens(false);
      camRig.orbitYaw = input.camOrbit.yaw;
      camRig.orbitPitch = input.camOrbit.pitch;
      camRig.zoom = THREE.MathUtils.clamp(1 + input.camOrbit.zoom, CFG.camera.minDistance / CFG.camera.distance, CFG.camera.maxDistance / CFG.camera.distance);
      camTarget.copy(view.focusPoint());
      camRig.dip = depth.dip;
      // The skycrane's snorkel is its load: with the dipping camera on, frame the intake as well.
      const hh = sim.heli, hoseOut = depth.settings.dipCam && hh && hh.type === 'skycrane' && hh.hose.length > 0.06;
      const cargoFocus = sim.sugar.active ? sim.sugar.tip : sim.carriedCargo().length ? view.bagPosCarried : hoseOut ? view.skycrane.curvePts[view.skycrane.curvePts.length - 1] : null;
      camRig.update(Math.max(rd, 1e-4), camTarget, heading, cargoFocus, sim);
    }
    if (fpView || rig) {
      // Keep the chase rig parked where the camera is, so leaving this view (or a crash) pulls out smoothly.
      camRig.pos.copy(camera.position);
      camRig.focus.copy(view.focusPoint());
      camRig.look.copy(view.focusPoint());
      camRig.yaw = heading;
      camRig.initialised = true;
    }
    // Dev and screenshot tooling can pin the camera anywhere (window.__helicoptea.freeCam), before the world
    // streams its detail and grass round the camera.
    if (freeCam.on) { camera.position.copy(freeCam.pos); camera.lookAt(freeCam.look); }
    kitchen.garden.update(rd * worldSpeed, view.focusPoint(), camera, sim); // grass wind, shadow follow (also in first person)
    fp.wasLive = fpLive;
    camera.updateMatrixWorld();
    depth.linearBlend = post.linear;
    depth.update(rd * worldSpeed, camera, vw, vh);
    hud.setPlumb(crashShown ? null : depth.readout);
    fp.flash = Math.max(0, fp.flash - frameDt * 1.6);
    hud.flash(fp.flash * fp.flash);

    // Audio bed follows the rotor, heard from wherever the camera is.
    const h = sim.heli;
    audio.setListener(camera);
    audio.updateRotor({
      type: sim.aircraft,
      pos: view.heliPos, quat: view.heliQuat, vel: h ? h.vel : null,
      yaw: h && h.ctlEcho ? h.ctlEcho.yaw : 0,
      view: fpLive ? 'cockpit' : cam.eff,
      overLiquid: !!h && sim.cups.some((c) => Math.hypot(h.pos.x - c.x, h.pos.z - c.z) < c.rIn + 0.03 && h.pos.y - c.waterY < 0.18 && h.pos.y > c.waterY),
      alive: !!h && started && !paused,
      rotorSpeed: h ? h.rotorSpeed : 0,
      thrustFrac: h ? h.thrustFrac / 0.9 : 0,
      load: h ? h.load : 0,
      heavy: sim.aircraft === 'chinook',
      agility: h && h.body ? (() => { const w = h.body.angvel(); return Math.hypot(w.x, w.y, w.z) / 2.5; })() : 0,
      cushion: h ? Math.max(0, 1 - h.groundDist / 0.18) * Math.min(1, h.thrustFrac * 2) : 0,
      crane: sim.aircraft === 'skycrane',
      pan: h && !fpView && cam.eff !== 'bolt' ? THREE.MathUtils.clamp(tmp.copy(h.pos).project(camera).x, -1, 1) : 0,
      dist: h ? camera.position.distanceTo(h.pos) : 1,
      wear: h && h.dmg ? Math.max(...h.dmg.wear) : 0,
      tailGone: !!(h && h.dmg && h.dmg.tail),
    });

    // Both milk sources share the stream sound, positioned by their actual outflow.
    const bk = sim.milk.bucket;
    const bucketRate = bk ? bk.flowOut + bk.spillRate : 0;
    const tankRate = h?.tank?.flowOut || 0;
    const pourRate = bucketRate + tankRate;
    const bucketPan = bucketRate > 0 ? tmp.copy(bk.pos).project(camera).x : 0;
    const tankPan = tankRate > 0 ? tmp.copy(h.pos).project(camera).x : 0;
    audio.updateTea(started && !paused ? sim.bags : null);
    audio.updatePour({
      pos: pourRate > 0 ? (bucketRate >= tankRate ? bk.pos : h.pos) : null,
      rate: started && !paused ? pourRate : 0,
      intoLiquid: events.some((e) => e.type === 'milkLand'),
      pan: pourRate > 0 ? (bucketPan * bucketRate + tankPan * tankRate) / pourRate : 0,
    });

    // HUD.
    flow.quiet = tutorial.active;
    if (started && !paused) flow.update(frameDt * worldSpeed);
    if (input.attachBtn && started && !paused) {
      const btn = input.attachBtn, ready = !!flow.candidate;
      const carried = sim.carriedCargo(), holding = sim.sugar.held || carried.length;
      if (ready && !btn.classList.contains('ready')) buzz(12);
      btn.classList.toggle('ready', ready);
      btn.classList.toggle('idle', !flow.job && !ready && !holding);
      input.touchRoot.classList.toggle('down', crashShown);
      const label = flow.job ? 'Swap' : holding && !ready ? 'Drop' : sim.sugar.active ? 'Grab' : 'Hook';
      if (input.attachLabel.textContent !== label) input.attachLabel.textContent = label;
      const carryingBucket = bk && carried.includes(bk);
      input.setTouchMode(sim.aircraft === 'skycrane', carryingBucket, carried.some(b => b.isBiscuit));
      input.pourBtn.classList.toggle('empty', !!carryingBucket && bk.vol < 1e-7);
    }
    if (started && !paused) tutorial.update(frameDt);
    if (!sim.assist && h) {
      const extra = sim.sugar.mass + sim.carriedCargo().reduce((m, b) => m + b.mass, 0);
      hud.setCollective(h.collective, Math.min(1, (h.def.mass + extra) / (h.def.mass * h.def.thrustToWeight)));
    }
    hud.updateBrew(view.projectCups(camera, vw, vh), flow.steepTimers);
    const tk = h && h.tank;
    hud.setTank(tk && started ? { fill: tk.vol / tk.capacity, doors: tk.doors,
      state: tk.auto ? `auto: ${tk.auto.phase === 'down' ? 'lowering' : tk.auto.phase === 'pump' ? 'pumping' : 'reeling in'}` : tk.salvo ? 'salvo' : tk.pumping ? 'pumping' : tk.flowOut > 0 ? 'dropping' : h.hose.submerged ? 'intake in' : '' } : null);
    hud.update(frameDt);

    const tR = performance.now();
    perf.phaseMs('sim', physMs);
    perf.phaseMs('update', tR - cpu0 - physMs);
    renderer.info.reset();
    perf.gpuBegin();
    // (On the lite tier the sun's shadow map is redrawn every other frame: still scenery is cached anyway,
    // and the moving things' shadows trail by one frame at most.)
    renderer.shadowMap.needsUpdate = !quality.lite || (renderedFrames & 1) === 0;
    // World matrices once per frame: every renderer.render() of the scene (hook camera, main view, AO
    // normals) would otherwise walk and update the whole scene graph again.
    matrices.update();
    phone?.update();
    // The hook camera feeds the cockpit display and, when shown, the inset.
    const looksDown = cam.eff === 'bolt';
    // The inset is an extra render of the world: the cockpit has it (its display shows it too); the other
    // modes only with Hook camera set to Always, and never where the picture already looks down.
    const wantLoadCam = !!h && !looksDown && (fpLive || fp.loadCam === 'always');
    const showPip = wantLoadCam && fp.loadCam !== 'off' && !crashShown;
    post.viaTarget = wantLoadCam;   // keep the world and the hook camera on the same shader variants
    if (wantLoadCam) {
      const hooks = h.def.hooks;
      // The skycrane's camera sits under the front of the tank, between the snorkel and the doors.
      const mount = h.type === 'kmax' ? [0.006, -0.025, 0] : h.type === 'skycrane' ? [0.004, -0.0335, -0.012] : hooks[hooks.length === 3 ? 1 : 0];
      loadCam.update(view.heliPos, view.heliQuat, mount, heading);
      const world = kitchen.garden.world;
      if (world) world.inset(loadCam.camera, loadCam.camera.far);
      loadCam.render(scene);
      if (world) world.restore();
    }
    const rect = showPip ? pipRect() : null;
    cockpit.setPipRect(rect, vw, vh);
    fp.readT -= frameDt;
    if (showPip && fp.readT <= 0) { fp.readT = 0.1; fp.readText = loadReadout(); }
    hud.setLoadCam(rect, fp.readText, sim.sugar.active ? 'TONGS CAM' : h && h.type === 'skycrane' ? 'BELLY CAM' : 'HOOK CAM');
    boltOverlay(cam.eff === 'bolt' && !crashShown, frameDt);
    if (cockpitUpload) { uploadCockpit(cockpitUpload); cockpitUpload = null; }
    post.render();
    if (fpView) cockpit.render();   // the cabin has its own sun and shadow map
    if (showPip) cockpit.renderPip();
    perf.gpuEnd();
    renderedFrames++;
    const renderMs = performance.now() - tR;
    perf.phaseMs('render', renderMs);

    // Dynamic resolution: protect frame rate before touching simulation quality.
    frameEMA = frameEMA * 0.95 + (frameDt * 1000) * 0.05;
    if (started && !paused && dynRes) {
      // Aim at the display's own refresh rate (120 Hz on a 120 Hz screen), and only trade resolution when the
      // GPU is the bottleneck: a CPU-bound frame (a slow phone) gains nothing from fewer pixels. Browsers that
      // don't report GPU time keep the old 60 Hz rule.
      const budget = 1000 / (fpsMeter.refreshHz || 60), gpu = perf.gpuMs;
      const slow = gpu >= 0 ? frameEMA > budget * 1.2 + 0.5 && gpu > budget * 0.8 : frameEMA > 19.5;
      const roomy = gpu >= 0 ? gpu < budget * 0.5 && frameEMA < budget * 1.1 + 0.5 : frameEMA < 14;
      if (slow) { lowFrames++; highFrames = 0; } else if (roomy) { highFrames++; lowFrames = 0; } else { lowFrames = highFrames = 0; }
      if (lowFrames > 90 && dprScale > 0.55) { dprScale = Math.max(0.55, dprScale - 0.1); lowFrames = 0; resize(); }
      if (highFrames > 240 && dprScale < 1) { dprScale = Math.min(1, dprScale + 0.1); highFrames = 0; resize(); }
    }
    if (debug.enabled) hud.setDebug(debug.text({ frameDt, frameEMA, physMs, steps, renderMs, ctl, dprScale, dpr: renderer.getPixelRatio(), quality, source: input.source, gamepad: input.gp }));
    else hud.setDebug(null);
    debug.updateColliders();
    perf.cpu[(perf.i - 1 + perf.cpu.length) % perf.cpu.length] = performance.now() - cpu0;
  }
  // Replay frames: the world stays frozen; the viewer poses the scene from the recording.
  function replayFrame(frameDt) {
    sim.drainEvents();
    recorder.frameEnd();
    hud.setLoadCam(null);
    kitchen.garden.update(frameDt, replay.stage.focus, camera, sim);
    const out = replay.update(frameDt);
    renderer.info.reset();
    renderer.shadowMap.needsUpdate = true;
    matrices.update();
    phone?.update();
    post.render();
    if (out.cockpit) cockpit.render();
    renderedFrames++;
  }

  requestAnimationFrame(frame);
  running = true;

  // Expose a tiny handle for console debugging and automated checks.
  window.__helicoptea = { THREE, freeCam, CFG, perf, phone, matrices, gpuBudget, get fpsMeter() { return fpsMeter; }, shadowCache, cam, cycleView, get camMode() { return cam.eff; }, tuning, tuningPanel, tuningKnobs, stageCrash: (kind) => stageCrash(sim, kind), cinema, cloth: kitchen.cloth, get world() { return kitchen.garden.world; }, depth, recorder, replay, flightStore, openReplay, get worldSpeed() { return worldSpeed; }, post, cockpit, fpRig, loadCam, setView, get viewMode() { return fp.mode; }, fp, Autopilot, setAircraft, AIRCRAFT_NAMES, sim, view, camRig, input, audio, renderer, quality, doAction, get frames() { return renderedFrames; }, get paused() { return paused; }, get started() { return started; }, tutorial, flow };
}

boot().catch((err) => showError('Helicoptea failed to start. Please reload.', err));
