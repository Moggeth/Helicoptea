import * as THREE from 'three';
import { CFG } from '../config.js';
import { buildTongs } from './kmaxModel.js';

const UP = new THREE.Vector3(0, 1, 0);
const hook = new THREE.Vector3(), cable = new THREE.Vector3();

// The suspension line runs from the belly fairlead to the pivot, leaving
// the two jaws free to open. Shorten the assembly on the landing pad.
export class TongView {
  constructor(scene) {
    this.root = new THREE.Group();
    this.tongs = buildTongs();
    this.line = new THREE.Mesh(new THREE.CylinderGeometry(0.00058, 0.00058, 1, 6),
      new THREE.MeshStandardMaterial({ color: 0x383333, roughness: 0.56, metalness: 0.45 }));
    this.root.add(this.line, this.tongs);
    this.root.visible = false;
    scene.add(this.root);
  }

  pose(pos, quat, tip, grip, cubeQuat) {
    this.root.visible = true;
    const g = this.tongs;
    hook.set(...CFG.kmax.hookOffset).applyQuaternion(quat).add(pos);
    g.position.copy(tip);
    const size = Math.min(1, hook.distanceTo(tip) / 0.033);
    g.scale.setScalar(size);
    if (cubeQuat) g.quaternion.copy(cubeQuat);
    else g.quaternion.setFromAxisAngle(UP, Math.atan2(2 * (quat.x * quat.z + quat.w * quat.y), 1 - 2 * (quat.x ** 2 + quat.y ** 2)));
    g.userData.setGrip(grip);
    cable.copy(UP).applyQuaternion(g.quaternion).multiplyScalar(size * 0.030).add(tip).sub(hook);
    this.line.position.copy(hook).addScaledVector(cable, 0.5);
    this.line.scale.y = Math.max(cable.length(), 0.00001);
    this.line.quaternion.setFromUnitVectors(UP, cable.normalize());
  }
}

export function poseKmax(model, phase) {
  model.userData.rotors.forEach((ro, i) => ro.rotation.set(0, i ? Math.PI / 2 - phase : phase, 0, 'ZXY'));
}
