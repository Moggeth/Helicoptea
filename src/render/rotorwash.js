import * as THREE from 'three';
import { ParticlePool } from './particles.js';
import { surfaceY } from '../sim/layout.js';
import { milkyTea } from './water.js';
import { shear } from './rippleField.js';
import { OpenWash, waterAt, hasWater } from './openWater.js';
import { LiquidImpacts } from './liquidImpacts.js';
import { RUNNER } from './cloth.js';

const tile = (x, z) => Math.floor(x) * 2048 + Math.floor(z);
const _drop = new THREE.Color();

const rand = (a, b) => a + Math.random() * (b - a);
const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) * 1.15;
const _c = new THREE.Color(), _mc = new THREE.Color();
const MIST = new THREE.Color(0.97, 0.96, 0.94);
const TWO_PI = Math.PI * 2;
// Blade count and a visual turn rate per aircraft. The real blade-passage rate of a tiny rotor is far
// above the frame rate; these keep the pounding readable (rings at 14-18 Hz) instead of aliasing.
const ROTOR = { kmax: { nb: 2, hz: 6 }, micro: { nb: 2, hz: 8 }, chinook: { nb: 3, hz: 5 }, skycrane: { nb: 6, hz: 2.6 } };
const PROBE = Array.from({ length: 6 }, (_, i) => [Math.cos(i / 6 * TWO_PI), Math.sin(i / 6 * TWO_PI)]);

// Where a rotor wake meets liquid: the cups, the milk crock and the bird bath (each a vessel with its own
// ripple field), open water outdoors (ponds, the stream, troughs, puddles: one roaming field, see
// openWater.js) and spilt milk and tea lying on the table. Couples each wake to each surface it lands
// on, drives the ripple fields, and throws spray, mist, slop over the rim and splashes off them; drops
// that land on something dry leave a wet spot that dries away.
// Presentation only: reads sim.air's wakes and sim.milk's puddles, never writes to the simulation.
//
// The air field's ray passes straight through liquid (there is no collider on tea), so the wake is
// intersected with each liquid's plane here instead of using the ray's hit point.
export class LiquidWash {
  constructor(view) {
    this.view = view;
    this.surfaces = [];
    this.tiles = new Map();
    this.pool = new ParticlePool(Math.max(120, Math.round(view.quality.particles * .85)), { liquid: true });
    view.scene.add(this.pool.points);
    this.open = hasWater() ? new OpenWash(view.quality) : null;
    this.waterAt = waterAt;
    this.spots = new LiquidImpacts(view.scene, view.quality.lite);
    this.crownBudget = 3;
    this.ringBudget = 2;
    this.stats = { coupled: 0, spray: 0, mist: 0, slop: 0, crowns: 0, spots: 0, open: 0, openSpray: 0, puddleSpray: 0, landed: 0, landedInLiquid: 0, ms: 0 };
    // A low jet runs up the glaze. Only jets that clear the lip can escape.
    this.confine = (p, v, k, dt) => {
      const s = this.surfaceAt(p[k] - v[k] * dt, p[k + 2] - v[k + 2] * dt);
      if (!s || p[k + 1] >= s.cup.topY) return;
      const c = s.cup, dx = p[k] - c.x, dz = p[k + 2] - c.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < c.rIn * c.rIn) return;
      const scale = (c.rIn - .0006) / Math.sqrt(d2);
      p[k] = c.x + dx * scale;
      p[k + 2] = c.z + dz * scale;
      if (v[k + 1] < .15) {
        const out = (dx * v[k] + dz * v[k + 2]) / d2;
        v[k] -= 1.3 * out * dx;
        v[k + 2] -= 1.3 * out * dz;
      }
    };
    this.floorFn = (x, z) => {
      const s = this.surfaceAt(x, z);
      if (s) return this.level(s, x, z);
      if (this.open?.on) {
        const y = this.open.surfaceY(x, z);
        if (Number.isFinite(y)) return y;
      }
      const base = surfaceY(x, z);
      return base + (base < -.5 ? .0032 : base === 0 && Math.abs(z) < RUNNER.halfZ ? RUNNER.lift : 0);
    };
    this.onLand = (x, y, z, size, speed, vx, vz, r, g, b) => {
      this.stats.landed++;
      // Secondary droplets are smaller than this threshold. No recursive splashes.
      if (size < .0015 || speed <= 0) return;
      const s = this.surfaceAt(x, z), o = this.open;
      const strong = size * speed > .00145;
      _drop.setRGB(r, g, b);
      if (s) {
        this.stats.landedInLiquid++;
        s.kick(x, z, .008 + Math.min(.025, size * speed * 7));
        if (strong && this.ringBudget >= 1) {
          s.addRipple(x, z, .16, this.view.time);
          this.ringBudget--;
        }
      } else if (o?.on && Number.isFinite(o.surfaceY(x, z))) {
        this.stats.landedInLiquid++;
        if (strong && this.ringBudget >= 1) {
          // A drop is smaller than a pond texel. Spread the push across nearby
          // cells and draw the fine wavefront at the exact point of contact.
          o.field.impulse(x - o.x, z - o.z, .009, o.field.dx * .62);
          this.spots.add(x, o.y, z, size, speed, vx, vz, o.spray, true);
          this.ringBudget--;
        }
      } else if (size >= .0019 && speed > .32) {
        this.spots.add(x, y, z, size, speed, vx, vz, _drop, false);
        this.stats.spots++;
      }
      if (strong) this.crown(x, y, z, _drop, speed, vx, vz);
    };
    // Mist and spray ride the air, except inside a vessel, where the wash spilling over the opening
    // recirculates: up and out along the walls (a cavity vortex), which is what lifts the mist out. Over
    // open water the air field (the table's) isn't there, so the outwash is a radial sheet that lifts at
    // its edge.
    this.windFn = (x, y, z, o) => {
      const s = this.surfaceAt(x, z);
      if (s && s.forcing.length && y < (s.cup.topY ?? s.cup.waterY + 0.02) + 0.004) {
        const f = s.forcing[0], c = s.cup;
        const dx = x - c.x - f.x, dz = z - c.z - f.z, d = Math.hypot(dx, dz) + 1e-4;
        return o.set(dx / d * f.vg * 0.35, f.vg * 0.3, dz / d * f.vg * 0.35);
      }
      const W = this.open;
      if (W && W.forcing.length && Math.abs(y - W.y) < 0.15) {
        const f = W.forcing[0];
        const dx = x - W.x - f.x, dz = z - W.z - f.z, d = Math.hypot(dx, dz) + 1e-4;
        if (d < f.foot * 5) {
          const k = f.vg * Math.exp(-d / (2.2 * f.foot)) * Math.min(1, d / (0.6 * f.foot));
          return o.set(dx / d * k * 0.8, k * (d > f.foot * 1.4 ? 0.35 : -0.2), dz / d * k * 0.8);
        }
      }
      view.sim.air.sample(x, y, z, o);
      if (o.y < 0 && y < surfaceY(x, z) + 0.006) o.y = 0.04;   // turned along the table, not through it
      return o;
    };
  }

  // The liquid levels move but vessel footprints are fixed. A particle only
  // visits the vessels overlapping its metre tile, even in the full neighbourhood.
  add(surface) {
    this.surfaces.push(surface);
    const c = surface.cup;
    for (let i = Math.floor(c.x - c.rIn); i <= c.x + c.rIn; i++) {
      for (let j = Math.floor(c.z - c.rIn); j <= c.z + c.rIn; j++) {
        const key = tile(i, j);
        if (!this.tiles.has(key)) this.tiles.set(key, []);
        this.tiles.get(key).push(surface);
      }
    }
    return surface;
  }

  surfaceAt(x, z) {
    const list = this.tiles.get(tile(x, z));
    if (list) for (const s of list) {
      const c = s.cup;
      if ((x - c.x) ** 2 + (z - c.z) ** 2 < c.rIn * c.rIn) return s;
    }
    return null;
  }

  level(s, x, z) {
    const c = s.cup;
    return Math.min(c.topY - .0008, c.waterY + s.field.heightAt(x - c.x, z - c.z));
  }

  // Before the surfaces update: work out which wake lands on which liquid, and how hard.
  couple() {
    const t0 = performance.now();
    const sim = this.view.sim, air = sim.air;
    for (const s of this.surfaces) s.forcing.length = 0;
    const W = this.open;
    if (W) W.forcing.length = 0;
    let coupled = 0, best = null;
    const type = sim.heli ? (sim.heli.type || 'micro') : 'micro';
    const rot = ROTOR[type] || ROTOR.micro;
    air.wakes.forEach((wk, wi) => {
      if (!wk.active || wk.vi <= 0 || wk.dir.y > -0.3) return;
      const R = wk.radius;
      for (const s of this.surfaces) {
        const v = s.cup;
        const sW = (v.waterY - wk.hub.y) / wk.dir.y;          // distance down the wake to this liquid
        if (sW <= 0 || sW > wk.len + 0.03) continue;           // above the rotor, or something solid first
        const px = wk.hub.x + wk.dir.x * sW, pz = wk.hub.z + wk.dir.z * sW;
        // Same wake model as the air field: ~2 v_i close in, spreading and slowing with distance.
        const vg = (2 * wk.vi) / (1 + Math.max(0, sW - R) / (3.5 * R));
        const foot = R * (0.75 + 0.35 * Math.min(2, sW / R));
        const dx = px - v.x, dz = pz - v.z, d = Math.hypot(dx, dz);
        if (d > v.rIn + foot) continue;
        const ov = Math.exp(-((Math.max(0, d - foot * 0.6) / (0.5 * foot)) ** 2));
        const I = Math.min(1.6, vg * vg * 0.1) * ov;
        if (I < 0.02) continue;
        s.forcing.push(this.forcing(dx, dz, vg, ov, I, foot, v.rIn, rot, wi, wk));
        coupled++;
      }
      // Open water: the water plane where the wake's ray came down (or beside it, for outwash landing on
      // a puddle's edge), if the rotor is above it and nothing solid came first.
      if (!W) return;
      const ex = wk.hub.x + wk.dir.x * wk.len, ey = wk.hub.y + wk.dir.y * wk.len, ez = wk.hub.z + wk.dir.z * wk.len;
      let wy = waterAt(ex, ez);
      const foot0 = R * (0.75 + 0.35 * Math.min(2, wk.len / R));
      if (!(wy === wy)) {
        for (const [cx, cz] of PROBE) {
          const y = waterAt(ex + cx * foot0 * 1.3, ez + cz * foot0 * 1.3);
          if (y === y && Math.abs(y - ey) < 0.05) { wy = y; break; }
        }
      }
      if (!(wy === wy)) return;
      const sW = (wy - wk.hub.y) / wk.dir.y;
      if (sW <= 0.005 || sW > wk.len + 0.03) return;
      const px = wk.hub.x + wk.dir.x * sW, pz = wk.hub.z + wk.dir.z * sW;
      const vg = (2 * wk.vi) / (1 + Math.max(0, sW - R) / (3.5 * R));
      const foot = R * (0.75 + 0.35 * Math.min(2, sW / R));
      const ov = Number.isFinite(waterAt(px, pz)) ? 1 : 0.6;
      const I = Math.min(1.8, vg * vg * 0.12) * ov;
      if (I < 0.02) return;
      const f = this.forcing(px, pz, vg, ov, I, foot, 0.35, rot, wi, wk);
      f.wy = wy;
      W.forcing.push(f);
      if (!best || I > best.I) best = f;
      coupled++;
    });
    if (W && best) {
      // Keep the roaming field under the strongest wake: move it on once the wake nears its edge (what
      // was rippling there carries over), then put the forcing in its local frame.
      const far = Math.hypot(best.x - W.x, best.z - W.z) > W.span * 0.2;
      if (far || !(Math.abs(best.wy - W.y) < 0.004)) W.place(best.x, best.z, best.wy);
      for (const f of W.forcing) { f.x -= W.x; f.z -= W.z; }
      // A second rotor over other water (a puddle beside the pond) stays out of this field.
      for (let i = W.forcing.length - 1; i >= 0; i--) if (Math.abs(W.forcing[i].wy - W.y) > 0.004) W.forcing.splice(i, 1);
      this.stats.open++;
    }
    this.stats.coupled = coupled;
    this.stats.ms = performance.now() - t0;
  }

  forcing(dx, dz, vg, ov, I, foot, rIn, rot, wi, wk) {
    return {
      x: dx, z: dz, I, vg: vg * ov,
      // Stagnation dimple, q/(ρ_w g) with q = ½ρv², drawn about ×4 (the field settles to ~40% of this).
      depth: Math.min(0.008, 6e-4 * vg * vg) * ov,
      a: Math.min(foot * 0.35, rIn * 0.45),
      ring: Math.max(0.012, Math.min(foot * 0.3, rIn * 0.6)), foot,
      nb: rot.nb, omega: TWO_PI * rot.hz * (wi === 1 ? -1 : 1), phase: wi * 1.7,
      tx: wk.dir.x, tz: wk.dir.z,
    };
  }

  // A short fan of secondary drops, carried forward by the incoming jet.
  crown(x, y, z, col, speed, vx, vz) {
    if (this.crownBudget < 1 || this.pool.count + 4 > this.pool.max) return;
    this.crownBudget--;
    this.stats.crowns++;
    const k = Math.min(1, speed * .85);
    const n = k > .8 ? 4 : 3, a0 = Math.random() * TWO_PI;
    for (let i = 0; i < n; i++) {
      const a = a0 + i / n * TWO_PI, hs = rand(.08, .25) * (.55 + k);
      this.pool.emit({ p: [x, y + .0009, z], v: [Math.cos(a) * hs + vx * .24, rand(.16, .42) * (.6 + k), Math.sin(a) * hs + vz * .24],
        life: .35, size0: rand(.0008, .00144), size1: .0006, col0: [col.r, col.g, col.b], alpha: .92, grav: 9.81, drag: .7, kind: 1 });
    }
  }

  // After the surfaces update: spray, mist and slop off every surface under the wash.
  update(dt) {
    const t0 = performance.now();
    const q = this.view.quality.steam;
    this.crownBudget = Math.min(4, this.crownBudget + dt * 54 * q);
    this.ringBudget = Math.min(3, this.ringBudget + dt * 62 * q);
    for (const s of this.surfaces) {
      for (const f of s.forcing) this.spray(s, f, dt, q / s.forcing.length);
    }
    if (this.open) {
      const w = this.open;
      w.update(dt, this.view.time);
      for (const f of w.forcing) this.spray(w, f, dt, q / w.forcing.length);
    }
    this.puddleSpray(dt, q);
    this.pool.update(dt, this.floorFn, this.windFn, this.onLand, this.confine);
    this.spots.update(dt);
    this.stats.ms += performance.now() - t0;
  }

  // Break the shear band into little jets. A leading bead peels off a crest,
  // trailed by finer spray with the same outward and tangential momentum.
  spray(s, f, dt, q) {
    const c = s.cup, open = !c, ox = c ? c.x : s.x, oz = c ? c.z : s.z;
    const col = open ? s.spray : s.opts.water ? _c.set(s.opts.water.color).lerp(MIST, .45) : milkyTea(c.brew, c.milk || 0, _c);
    const tint = [col.r, col.g, col.b];
    const power = Math.min(1.25, Math.max(0, (f.vg - .95) * .48));
    const rate = q * (open ? 245 : 135) * power ** 1.5;
    const swirl = Math.sign(f.omega) * .17;
    s.sprayAcc = (s.sprayAcc || 0) + dt * rate;
    while (s.sprayAcc >= 1) {
      s.sprayAcc--;
      const a = Math.random() * TWO_PI;
      const radius = f.ring * rand(.7, 1.6) + rand(0, .36) * f.foot;
      let x = f.x + Math.cos(a) * radius, z = f.z + Math.sin(a) * radius;
      if (c && x*x + z*z > (.93 * c.rIn) ** 2) {
        // A small cup may intercept just one side of a wide wake.
        const r = c.rIn * rand(.34, .91);
        x = Math.cos(a) * r;
        z = Math.sin(a) * r;
        if (Math.random() > shear(f, x, z)) continue;
      }
      const y = open ? s.surfaceY(ox + x, oz + z) : this.level(s, ox + x, oz + z);
      if (!Number.isFinite(y)) continue;
      const dx = x - f.x, dz = z - f.z, d = Math.sqrt(dx*dx + dz*dz) + .0001;
      const hx = (dx - swirl * dz) / d + f.tx * .55;
      const hz = (dz + swirl * dx) / d + f.tz * .55;
      const hs = Math.min(4, f.vg) * rand(.17, .46);
      const up = (Math.random() < .27 ? rand(.75, 1.17) : rand(.26, .64)) * Math.sqrt(power);
      const size = rand(.00165, .00345);
      const n = Math.random() < .76 ? 2 : 1;
      const delay = Math.max(0, dt - s.sprayAcc / rate);
      for (let i = 0; i < n; i++) {
        const speed = i ? hs * rand(.68, .86) : hs;
        this.pool.emit({ p: [ox + x, y + .001, oz + z], v: [hx * speed, i ? up * rand(.56, .87) : up, hz * speed],
          life: .75, delay, size0: i ? size * .55 : size, size1: .0009, col0: tint, alpha: .92, grav: 9.81, drag: .8, kind: 1 });
        if (open) this.stats.openSpray++;
        else this.stats.spray++;
      }
    }

    if (c) {
      // The far wall throws bigger beads as the surface surges against it.
      const surge = Math.min(1.5, .35 + s.field.rimSurge * 30);
      const rate = q * 27 * Math.min(3, Math.max(0, f.vg - 1.6)) ** 1.3 * surge;
      s.slopAcc = (s.slopAcc || 0) + dt * rate;
      while (s.slopAcc >= 1) {
        s.slopAcc--;
        const off = Math.hypot(f.x, f.z) > c.rIn * .2;
        const a = (off ? Math.atan2(-f.z, -f.x) : Math.random() * TWO_PI) + gauss() * 1.1;
        const dx = Math.cos(a), dz = Math.sin(a), x = ox + dx * c.rIn * .93, z = oz + dz * c.rIn * .93;
        const hs = rand(.21, .59) + f.vg * .05;
        this.pool.emit({ p: [x, this.level(s, x, z) + .0015, z], v: [dx * hs + f.tx * .3, rand(.65, 1.08), dz * hs + f.tz * .3],
          life: .85, delay: Math.max(0, dt - s.slopAcc / rate), size0: rand(.0022, .0038), size1: .0016, col0: tint, alpha: .95, grav: 9.81, drag: .5, kind: 1 });
        this.stats.slop++;
      }
    }

    // Translucent mist hangs behind a pass. Spend a fixed number of attempts
    // even on a narrow puddle where most of the wake misses the water.
    s.mistAcc = (s.mistAcc || 0) + dt * q * (open ? 88 : 48) * power;
    while (s.mistAcc >= 1) {
      s.mistAcc--;
      const a = Math.random() * TWO_PI, r = (c ? c.rIn * .9 : f.foot) * Math.sqrt(Math.random());
      const x = (c ? 0 : f.x) + Math.cos(a) * r, z = (c ? 0 : f.z) + Math.sin(a) * r;
      const y = open ? s.surfaceY(ox + x, oz + z) : c.waterY;
      if (!Number.isFinite(y) || Math.random() > shear(f, x, z)) continue;
      const angle = Math.atan2(z - f.z, x - f.x) + swirl, hs = f.vg * rand(.09, .24);
      const mc = _mc.copy(col).lerp(MIST, .78);
      this.pool.emit({ p: [ox + x, y + .003, oz + z], v: [Math.cos(angle) * hs, rand(.05, .24), Math.sin(angle) * hs],
        life: rand(.65, 1.6), size0: .008, size1: open ? .061 : .039, col0: [mc.r, mc.g, mc.b],
        alpha: .16 * Math.min(1, f.I), grav: -.02, drag: .9 });
      this.stats.mist++;
    }
  }

  // Spilt milk and tea lying on the table, the floor or the lawn: a thin film, so no ripple field, but a
  // wash across it strips spray off it like rain off a windscreen.
  puddleSpray(dt, q) {
    const sim = this.view.sim, pds = sim.milk ? sim.milk.puddles : null;
    if (!pds || !pds.length) return;
    for (const wk of sim.air.wakes) {
      if (!wk.active || !(wk.vg > 0.8)) continue;
      const fr = wk.footR;
      for (const pd of pds) {
        if (Math.abs(pd.y - wk.hit.y) > 0.02 || pd.r < 0.004) continue;
        const dx = pd.x - wk.hit.x, dz = pd.z - wk.hit.z, d = Math.hypot(dx, dz);
        if (d > pd.r + fr * 1.4) continue;
        const ov = Math.exp(-((Math.max(0, d - pd.r - fr * 0.3) / fr) ** 2));
        const rate = q * 70 * Math.pow(Math.max(0, wk.vg * ov - 1.0), 1.4) * Math.min(1, pd.r / 0.02);
        pd.washAcc = (pd.washAcc || 0) + dt * rate;
        if (pd.washAcc < 1) continue;
        milkyTea(pd.brew, pd.milk, _c);
        while (pd.washAcc > 1) {
          pd.washAcc -= 1;
          const pa = Math.random() * TWO_PI, pr = pd.r * 0.9 * Math.sqrt(Math.random());
          const x = pd.x + Math.cos(pa) * pr, z = pd.z + Math.sin(pa) * pr;
          const ex = x - wk.hit.x, ez = z - wk.hit.z, e = Math.hypot(ex, ez) + 1e-4;
          const hs = wk.vg * rand(0.15, 0.45);
          this.pool.emit({ p: [x, pd.y + 0.0012, z], v: [ex / e * hs, rand(0.12, 0.5), ez / e * hs], life: rand(0.4, 0.8),
            size0: rand(0.0011, 0.0024), size1: 0.0008, col0: [_c.r, _c.g, _c.b], alpha: 0.92, grav: 9.81, drag: 0.8, kind: 1 });
          this.stats.puddleSpray++;
        }
      }
    }
  }

  clear() {
    this.pool.clear();
    for (const s of this.surfaces) {
      s.forcing.length = 0;
      s.field.flatten();
      s.sprayAcc = s.mistAcc = s.slopAcc = s.washS = 0;
      for (const r of s.ripples) r.z = -100;
    }
    if (this.open) this.open.sprayAcc = this.open.mistAcc = 0;
    if (this.open) this.open.clear();
    this.spots.clear();
    this.crownBudget = 3;
    this.ringBudget = 2;
  }
}
