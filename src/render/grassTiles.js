import * as THREE from 'three';

// Conservative occupancy of a bilinearly filtered grass mask. A summed-area table makes a tile query
// constant time; expanding by one texel includes both filter taps at boundaries.
export class GrassOccupancy {
  constructor(mask) {
    this.rect = mask.rect;
    const { data, width, height } = mask.texture.image;
    this.data = data; this.width = width; this.height = height;
    this.sum = new Uint32Array((width + 1) * (height + 1));
    for (let y = 0; y < height; y++) {
      let row = 0;
      for (let x = 0; x < width; x++) {
        row += data[(y * width + x) * 4] > 0 ? 1 : 0;
        this.sum[(y + 1) * (width + 1) + x + 1] = this.sum[y * (width + 1) + x + 1] + row;
      }
    }
  }
  intersects(x0, z0, x1, z1, heights = null) {
    const r = this.rect, w = this.width, h = this.height;
    if (x1 < r.x || z1 < r.y || x0 > r.x + r.z || z0 > r.y + r.w) return false;
    const a = Math.max(0, Math.floor((x0 - r.x) / r.z * w) - 1);
    const b = Math.min(w, Math.ceil((x1 - r.x) / r.z * w) + 1);
    const c = Math.max(0, Math.floor((z0 - r.y) / r.w * h) - 1);
    const d = Math.min(h, Math.ceil((z1 - r.y) / r.w * h) + 1);
    const s = this.sum, stride = w + 1;
    if (s[d * stride + b] - s[c * stride + b] - s[d * stride + a] + s[c * stride + a] === 0) return false;
    // The neighbourhood's height channel spans four metres but each block covers just a few
    // texels. Include the whole filter footprint, even the heights of taps with zero density.
    if (heights) {
      let lo = 255, hi = 0;
      for (let j = c; j < d; j++) for (let i = a; i < b; i++) {
        const v = this.data[(j * w + i) * 4 + 3];
        lo = Math.min(lo, v); hi = Math.max(hi, v);
      }
      heights.set(lo / 255, hi / 255);
    }
    return true;
  }
}

// A single draw per layer. One offset supplies 16x16 consecutive instances, with the shader
// decoding the position within the block. The list for a 340x340 window fits in under 4 KB.
export const BLOCK = 16;
export function grassTiles(base, material, nx, nz, mask, { tuft = 1, shadows = false } = {}) {
  const root = new THREE.Group();
  root.material = material;
  const occupancy = new GrassOccupancy(mask);
  const g = new THREE.InstancedBufferGeometry();
  g.index = base.index;
  for (const [key, a] of Object.entries(base.attributes)) g.setAttribute(key, a);
  const u = material.userData.u, win = u.uWin.value, blade = u.uBlade.value;
  const tiles = [];
  const radius = Math.min(nx, nz) * 0.5 * u.uFade.value.y;
  for (let z = 0; z < nz; z += BLOCK) for (let x = 0; x < nx; x += BLOCK) {
    const right = Math.min(nx, x + BLOCK) + (tuft - 1) * 0.4131;
    const bottom = Math.min(nz, z + BLOCK) + (tuft - 1) * 0.7593;
    // Outside the circular fade every blade collapses. Test the closest possible jittered root.
    if (blade.w && Math.hypot(Math.max(0, x - nx / 2, nx / 2 - right),
        Math.max(0, z - nz / 2, nz / 2 - bottom)) > radius + 0.001) continue;
    tiles.push({ x, z, right, bottom, box: new THREE.Box3() });
  }
  const offsets = new THREE.InstancedBufferAttribute(new Float32Array(tiles.length * 2), 2, false, BLOCK * BLOCK);
  offsets.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aBlock', offsets);
  g.instanceCount = 0;
  const mesh = new THREE.Mesh(g, material);
  mesh.name = 'grass-tile'; mesh.receiveShadow = shadows;
  mesh.userData.noAO = true; mesh.renderOrder = -1;
  mesh.frustumCulled = false; // the list below already uses this camera's exact planes
  root.add(mesh);

  let lastX = NaN, lastZ = NaN;
  const occupied = [], height = new THREE.Vector2();
  const scale = u.uHeightScale.value, ground = u.uGroundY.value;
  const length = blade.z * 1.3 * 1.25, pad = length + blade.x * 2.6 + 0.002;
  function place() {
    occupied.length = 0;
    lastX = win.x; lastZ = win.y;
    for (const t of tiles) {
      const x0 = (win.x + t.x) * win.z, z0 = (win.y + t.z) * win.z;
      const x1 = (win.x + t.right) * win.z, z1 = (win.y + t.bottom) * win.z;
      if (!occupancy.intersects(x0, z0, x1, z1, scale ? height : null)) continue;
      t.box.min.set(x0 - pad, ground + height.x * scale - 0.002, z0 - pad);
      t.box.max.set(x1 + pad, ground + height.y * scale + pad, z1 + pad);
      occupied.push(t);
    }
  }

  // Called before Three collects render items, including on the hook camera's own render.
  // The buffer is shared between views. Re-upload only if the visible block sequence changed.
  root.select = (frustum) => {
    if (lastX !== win.x || lastZ !== win.y) place();
    const a = offsets.array;
    let count = 0, changed = false;
    for (const t of occupied) {
      if (!frustum.intersectsBox(t.box)) continue;
      if (a[count] !== t.x || a[count + 1] !== t.z) {
        a[count] = t.x; a[count + 1] = t.z;
        changed = true;
      }
      count += 2;
    }
    if (changed) offsets.needsUpdate = true;
    g.instanceCount = count / 2 * BLOCK * BLOCK;
    mesh.visible = count > 0;
  };
  return root;
}
