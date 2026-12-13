import * as THREE from 'three';
import { RAPIER } from './physics.js';
import { CFG } from '../config.js';

const ZERO = { x: 0, y: 0, z: 0 };
const REACH = 0.165, WIDTH = 0.036, MELT_TIME = 3;
const v = new THREE.Vector3();

// The cube itself is the pendulum bob. Keep the rope joint on its centre so
// a swinging load doesn't spin like a top. Opening the jaws preserves momentum.
export class Sugar {
  constructor(sim) {
    this.sim = sim;
    this.cubes = sim.props.items.filter(it => it.def.id.startsWith('sugar'));
    this.tip = new THREE.Vector3();
    this.held = null;
    this.reset();
  }

  reset() {
    this.release('silent');
    this.grip = 0;
    for (const c of this.sim.cups) c.sugar = 0;
    for (const it of this.cubes) {
      it.body.setEnabled(true);
      it.body.setLinearDamping(0.05);
      it.melt = it.wait = 0;
      it.cup = null;
    }
  }

  get active() { return this.sim.heli?.type === 'kmax' && !this.sim.bare; }
  get mass() { return this.held?.def.mass || 0; }
  get tension() {
    return this.held && this.held.track.currP.distanceTo(this.sim.heli.hookWorld) > this.length * 0.98
      ? this.mass * CFG.physics.gravity : 0;
  }

  candidate() {
    if (!this.active || this.held) return null;
    return this.candidateAt(this.sim.heli.hookWorld);
  }

  candidateAt(hook) {
    const h = this.sim.heli;
    if (h.up.y < 0.9 || h.vel.lengthSq() > 0.36) return null;
    let best = null, score = Infinity;
    for (const it of this.cubes) {
      if (it.cup || it.wait) continue;
      const p = it.track.currP, dy = hook.y - p.y;
      const r = Math.hypot(hook.x - p.x, hook.z - p.z);
      if (r > WIDTH || dy < 0.035 || dy > REACH) continue;
      // Prefer the exposed top of a stack. Never pluck the support out from underneath.
      if (this.cubes.some(other => {
        if (other === it || other.cup || other.wait) return false;
        const q = other.track.currP;
        return q.y > p.y + 0.009 && q.y < p.y + 0.032 && Math.abs(q.x - p.x) < 0.016 && Math.abs(q.z - p.z) < 0.016;
      })) continue;
      if (r < score) { best = it; score = r; }
    }
    return best;
  }

  toggle() {
    if (this.held) return this.release('drop');
    const it = this.candidate();
    if (!it) return false;
    const h = this.sim.heli;
    this.length = h.hookWorld.distanceTo(it.track.currP);
    const anchor = new THREE.Vector3(...h.def.hooks[0]);
    this.joint = this.sim.world.createImpulseJoint(RAPIER.JointData.rope(this.length, anchor, ZERO), h.body, it.body, true);
    this.held = it;
    this.strain = 0;
    it.body.setLinearDamping(1.45);
    it.body.setAngularDamping(7);
    this.sim.emit('sugarGrab', { pos: it.track.currP.clone() });
    return true;
  }

  release(reason) {
    if (!this.held) return false;
    const it = this.held;
    this.sim.world.removeImpulseJoint(this.joint, true);
    this.joint = this.held = null;
    it.body.setLinearDamping(0.05);
    it.body.setAngularDamping(0.3);
    if (reason !== 'silent') this.sim.emit('sugarDrop', { pos: it.track.currP.clone(), reason });
    return true;
  }

  step(dt) {
    const h = this.sim.heli;
    if (this.active) {
      const hook = h.hookWorld;
      if (this.held) {
        const p = this.held.track.currP;
        const swing = Math.hypot(hook.x - p.x, hook.z - p.z) / this.length;
        const fast = Math.hypot(h.vel.x, h.vel.z) > 0.82;
        // Short bumps on pickup are harmless. Sustained hard banking, a wild swing
        // or a flat-out dash can pull a cube through the jaws.
        this.strain = Math.max(0, this.strain + dt * (h.up.y < 0.82 || swing > 0.65 || fast ? 1 : -2));
        if (this.strain > 0.18 || h.dmg.shed) this.release('slip');
      }
      const target = this.held || this.candidate();
      if (target) this.tip.copy(target.track.currP);
      else {
        v.copy(hook);
        v.y -= Math.min(0.105, Math.max(0.01, h.skidClearance + 0.009));
        this.tip.lerp(v, 1 - Math.exp(-dt * 32));
        if (this.tip.distanceToSquared(hook) > REACH ** 2) this.tip.copy(v);
      }
      this.grip = THREE.MathUtils.clamp(this.grip + (this.held ? 1 : -1) * dt * 9, 0, 1);
    }

    for (const it of this.cubes) {
      if (it === this.held) continue;
      const p = it.track.currP;
      if (it.wait > 0) {
        it.wait -= dt;
        if (it.wait <= 0) this.refill(it);
      } else if (it.cup) {
        const amount = Math.min(dt / MELT_TIME, 1 - it.melt);
        it.cup.sugar += amount;
        it.melt += amount;
        if (it.melt >= 1) {
          this.sim.emit('sugarDissolved', { cup: it.cup, pos: p.clone() });
          it.body.setEnabled(false);
          it.wait = 2;
        }
      } else if (!it.body.isSleeping()) {
        for (const c of this.sim.cups) {
          if (p.y > c.waterY || p.y < c.floorY || Math.abs(p.x - c.x) > c.rIn ||
              (p.x - c.x) ** 2 + (p.z - c.z) ** 2 > (c.rIn - 0.004) ** 2) continue;
          it.cup = c;
          const speed = Math.abs(it.body.linvel().y);
          it.body.setLinearDamping(32);
          this.sim.emit('sugarSplash', { cup: c, pos: p.clone(), speed });
          break;
        }
      }
    }
  }

  refill(it) {
    // Use a free spot by the bowl. Never materialise a cube inside a stack.
    for (const slot of this.cubes) {
      const { p, q } = slot.home;
      if (this.cubes.some(o => o !== it && !o.wait && o.track.currP.distanceTo(p) < 0.0159)) continue;
      it.body.setEnabled(true);
      it.body.setTranslation(p, true);
      it.body.setRotation(q, true);
      it.body.setLinvel(ZERO, true);
      it.body.setAngvel(ZERO, true);
      it.body.setLinearDamping(0.05);
      it.track.capture(it.body);
      it.track.capture(it.body);
      it.melt = it.wait = 0;
      it.cup = null;
      return;
    }
    it.wait = 0.5;
  }
}
