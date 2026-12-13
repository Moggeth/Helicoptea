import { Vector3 } from 'three';
import { CFG } from '../config.js';
import { RAPIER, GROUPS, Track } from './physics.js';
import { gearDrop } from './aircraft.js';
import { hookedMass } from './collective.js';

const hook = new Vector3(), loop = new Vector3();
const jobs = {
  sugar: { id: 'kmax', label: 'K-MAX for sugar' },
  tea: { id: 'micro', label: 'Micro heli for tea' },
  bucket: { id: 'micro', label: 'Micro heli for the bucket' },
  biscuits: { id: 'chinook', label: 'Chinook for biscuits' },
  milk: { id: 'skycrane', label: 'Skycrane for milk' },
};

// Called only when Hook would otherwise do nothing. Keep the pilot in charge
// of the actual pickup, even if the new tool is already aligned.
export function nearbyJob(sim) {
  const h = sim.heli;
  if (!h || sim.bare || h.grounded || h.up.y < 0.9 || h.vel.lengthSq() > 0.36 ||
      h.tank?.auto || h.tank?.pumping || sim.sugar.held || sim.carriedCargo().length) return null;
  if (!sim.sugar.active) {
    hook.set(...CFG.kmax.hookOffset).applyQuaternion(h.quat).add(h.pos);
    if (sim.sugar.candidateAt(hook)) return jobs.sugar;
  } else {
    hook.set(...CFG.heli.hookOffset).applyQuaternion(h.quat).add(h.pos);
    for (const b of sim.cargoItems()) {
      if (b.retiring) continue;
      b.loopPosition(loop);
      if (hook.distanceToSquared(loop) < CFG.cargo.attachRadius ** 2) return b.isBucket ? jobs.bucket : jobs.tea;
    }
  }
  if (h.type !== 'chinook') {
    hook.set(...CFG.chinook.hooks[1]).applyQuaternion(h.quat).add(h.pos);
    if (sim.biscuits.pegs.some(p => hook.distanceToSquared(p.tip) < CFG.cargo.attachRadius ** 2)) return jobs.biscuits;
  }
  const bowl = sim.milk.bowl;
  if (!h.tank && h.pos.y > bowl.topY && h.pos.y - bowl.topY < 0.2 &&
      (h.pos.x - bowl.x) ** 2 + (h.pos.z - bowl.z) ** 2 < bowl.rIn ** 2) return jobs.milk;
  return null;
}

// No step elapses between testing the fit and exchanging bodies. Refresh the
// query tree explicitly here, since normal flight uses lazy ray queries.
export function prepareReplacement(sim, id) {
  const { world, heli: old } = sim;
  old.updateCached();
  const pos = old.pos.clone();
  const hit = world.castRay(new RAPIER.Ray(pos, { x: 0, y: -1, z: 0 }), 1.2, true, undefined, GROUPS.queryWorld);
  const floor = hit ? hit.timeOfImpact : 1.2;
  const landed = old.grounded && floor <= old.def.gearDrop + 0.007;
  const drop = gearDrop(id);
  // Keep the wheels on the same surface. In flight only lift if longer
  // landing gear would enter the surface immediately beneath us.
  const clearance = landed ? 0.0015 : Math.max(0.0015, floor - drop);
  pos.y += clearance + drop - floor;
  const next = sim.buildHeli(id, pos, old.heading(), clearance);
  if (!landed) next.body.setRotation(old.quat, true);
  next.body.setLinvel(old.vel, true);
  next.body.setAngvel(old.body.angvel(), true);
  next.body.recomputeMassPropertiesFromColliders();
  next.updateCached();
  next.track = new Track(next.body);
  next.grounded = landed;
  next.skidClearance = clearance;
  next.rotorSpeed = old.rotorSpeed;
  next.rotorPhase = old.rotorPhase;
  for (const seg of next.hose?.segs || []) seg.body.setLinvel(old.vel, true);

  world.propagateModifiedBodyPositionsToColliders();
  world.updateSceneQueries();
  const parts = sim.damage.rotorStrikes ? next.colliders.concat(next.rotors) : next.colliders;
  for (const c of parts) {
    // Aircraft groups exclude each other and the hose. Check the actual
    // colliders, including the longer tandem discs, before releasing the load.
    if (world.intersectionWithShape(c.translation(), c.rotation(), c.shape, undefined, c.collisionGroups(), c, next.body)) {
      sim.removeHeli(next);
      return null;
    }
  }
  return next;
}

// Each controller filters thrust differently. Start it under the new weight
// so it never has to spool up from pad idle halfway through a hover.
export function primeLift(sim, h) {
  if (h.grounded) return;
  const dry = h.def.mass - (h.tankMass || 0);
  const hose = h.hose?.segs.reduce((m, s) => m + s.mass, 0) || 0;
  // A fully deployed intake also feels the rotor wash. In a level hover
  // this adds about half the dry hose weight. Taper off close to the ground.
  const hanging = hose ? Math.min(1, (h.skidClearance + 0.01) / h.hose.length) : 0;
  const load = h.def.mass + hookedMass(sim) + 1.5 * hose * hanging;
  const max = dry * h.def.thrustToWeight * CFG.physics.gravity;
  const available = max * h.rotorSpeed ** 2;
  h.thrust = Math.min(available, load * CFG.physics.gravity / Math.max(0.5, h.up.y));
  h.collective = h.thrust / available;
  h.thrustFrac = h.thrust / max;
  if (h.type === 'chinook') {
    h.tCommon = h.thrust / 2;
    h.rotorThrust.fill(h.tCommon);
  }
  if (h.tank) h.tLag = h.thrust;
  if (h.rotorT) h.rotorT.fill(h.thrust / h.rotorT.length);
}
