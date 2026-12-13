import * as THREE from 'three';
import { CFG } from '../config.js';
import { Helicopter } from './helicopter.js';

const K = CFG.kmax;
export const HUBS = K.hubs, CANT = K.cant, RADIUS = K.rotorRadius;
const Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const section = (name, pos, half, mass, gear = false) => ({ name, pos, half, mass, collide: true, gear });
const wheel = (name, x, z) => section(name, [x, -0.034, z], [0.003, 0.006, 0.006], 0.001, true);
export const KMAX_PARTS = [
  section('cockpit', [0, 0, -0.048], [0.014, 0.021, 0.024], 0.010),
  section('fuselage', [0, 0.001, -0.003], [0.011, 0.022, 0.023], 0.014),
  section('engines', [0, 0.012, 0.025], [0.012, 0.011, 0.018], 0.008),
  section('tailBoom', [0, 0.008, 0.073], [0.005, 0.006, 0.034], 0.004),
  section('fin', [0, 0.017, 0.111], [0.003, 0.020, 0.010], 0.002),
  wheel('gearL', -0.028, 0.012), wheel('gearR', 0.028, 0.012), wheel('gearN', 0, -0.050),
  section('mast', [0, 0.031, 0], [0.010, 0.011, 0.013], 0.005),
  ...HUBS.flatMap((_, rotor) => [0, 1].map((k) => ({
    name: 'blade' + (rotor ? 'R' : 'L') + k, blade: { rotor, k },
    pos: [0, 0, 0], half: [RADIUS / 2, 0.0015, 0.004], mass: 0.0015, collide: false,
  }))),
];

export class Kmax extends Helicopter {
  constructor(sim, pos, yaw) {
    super(sim, pos, yaw, K, KMAX_PARTS);
    this.type = 'kmax';
    this.def = {
      id: 'kmax', name: 'K-MAX', mass: K.mass, parts: KMAX_PARTS, hooks: [K.hookOffset],
      rotorRadius: RADIUS, gearDrop: K.skidDrop, thrustToWeight: K.thrustToWeight,
      impactDv: CFG.crash.impactDv, explosionImpulse: CFG.crash.explosionImpulse, scale: 1.2,
    };
    this.hookWorlds = [this.hookWorld];
    this.rotorT = [0, 0];
  }

  applyForces(dt, ctl, assist) {
    super.applyForces(dt, ctl, assist);
    this.rotorT.fill(this.thrust / 2);
  }

  // The shafts share a gearbox. The other pair crosses the centre line a quarter turn later.
  phaseOf(i) { return i ? Math.PI / 2 - this.rotorPhase : this.rotorPhase; }

  bladePose({ blade: { rotor, k } }) {
    const quat = new THREE.Quaternion().setFromAxisAngle(Z, rotor ? -CANT : CANT)
      .multiply(new THREE.Quaternion().setFromAxisAngle(Y, this.phaseOf(rotor) + k * Math.PI));
    const pos = new THREE.Vector3(RADIUS / 2, 0, 0).applyQuaternion(quat).add(new THREE.Vector3(...HUBS[rotor]));
    return { pos, quat, spin: rotor ? -1 : 1 };
  }
}
