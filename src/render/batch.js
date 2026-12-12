import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Stream pieces into typed arrays as they arrive. The builders reuse geometries and matrices, so
// deferring transforms until build() would lose changes. Only the finished group needs a GPU geometry.
function grow(array, size) {
  const next = new array.constructor(size);
  next.set(array);
  return next;
}

class PackedGroup {
  constructor(mat, cast, receive, rm) {
    this.mat = mat;
    this.cast = cast;
    this.receive = receive;
    this.n = this.count = 0;
    this.positions = new Float32Array(0);
    this.uv = new Float32Array(0);
    this.normals = new Int8Array(0);
    this.colors = new Uint16Array(0);
    this.rm = rm ? new Uint8Array(0) : null;
    this.indices = new Uint32Array(0);
  }

  reserve(n, count) {
    if (n * 3 > this.positions.length) {
      const capacity = Math.max(64, n, Math.ceil(this.positions.length / 2)); // 1.5x vertices
      this.positions = grow(this.positions, capacity * 3);
      this.uv = grow(this.uv, capacity * 2);
      this.normals = grow(this.normals, capacity * 3);
      this.colors = grow(this.colors, capacity * 3);
      if (this.rm) this.rm = grow(this.rm, capacity * 2);
    }
    if (count > this.indices.length) {
      this.indices = grow(this.indices, Math.max(96, count, Math.ceil(this.indices.length * 1.5)));
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry(), n = this.n;
    // Trim spare capacity so long-lived meshes retain only what they draw.
    g.setAttribute('position', new THREE.BufferAttribute(this.positions.slice(0, n * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.normals.slice(0, n * 3), 3, true));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uv.slice(0, n * 2), 2));
    g.setAttribute('color', new THREE.BufferAttribute(this.colors.slice(0, n * 3), 3, true));
    if (this.rm) g.setAttribute('rm', new THREE.BufferAttribute(this.rm.slice(0, n * 2), 2, true));
    const index = this.indices.subarray(0, this.count);
    // 0xffff is reserved for primitive restart on WebGL2.
    g.setIndex(new THREE.BufferAttribute(n > 65535 ? index.slice() : new Uint16Array(index), 1));
    return g;
  }
}

const normalMatrix = new THREE.Matrix3(), v = new THREE.Vector3(), tint = new THREE.Color();
// Match applying the normal matrix to a float32 buffer before quantization.
const pack = x => Math.round(Math.max(-1, Math.min(1, Math.fround(x))) * 127);

export class Batcher {
  constructor() { this.groups = new Map(); }

  add(geo, mat, matrix, color = 0xffffff, { cast = true, receive = true, rm = null } = {}) {
    const key = `${mat.uuid}|${+cast}${+receive}${rm ? 1 : 0}`;
    let group = this.groups.get(key);
    if (!group) {
      group = new PackedGroup(mat, cast, receive, rm);
      this.groups.set(key, group);
    }
    const { position, normal, uv, shade } = geo.attributes;
    const base = group.n, n = position.count, count = geo.index ? geo.index.count : n;
    group.reserve(base + n, group.count + count);
    const { positions, normals, colors, indices } = group;
    for (let i = 0; i < count; i++) indices[group.count + i] = base + (geo.index ? geo.index.getX(i) : i);
    group.n += n;
    group.count += count;

    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(position, i);
      if (matrix) v.applyMatrix4(matrix);
      v.toArray(positions, (base + i) * 3);
      if (uv) {
        group.uv[(base + i) * 2] = uv.getX(i);
        group.uv[(base + i) * 2 + 1] = uv.getY(i);
      }
    }
    let source = normal;
    if (!normal || globalThis.__pieceAudit) {
      const piece = new THREE.BufferGeometry();
      piece.setAttribute('position', new THREE.BufferAttribute(positions.subarray(base * 3, group.n * 3), 3));
      if (geo.index) piece.setIndex(geo.index);
      if (globalThis.__pieceAudit) auditPiece(piece, mat);
      if (!normal) { piece.computeVertexNormals(); source = piece.attributes.normal; }
    }
    if (matrix && normal) normalMatrix.getNormalMatrix(matrix);
    tint.set(color);
    const r = Math.round(tint.r * 65535), g = Math.round(tint.g * 65535), b = Math.round(tint.b * 65535);
    const rough = rm && Math.round(rm[0] * 255), metal = rm && Math.round(rm[1] * 255);
    for (let i = 0; i < n; i++) {
      const j = base + i, k = j * 3;
      v.fromBufferAttribute(source, i);
      if (matrix && normal) v.applyNormalMatrix(normalMatrix);
      normals[k] = pack(v.x); normals[k + 1] = pack(v.y); normals[k + 2] = pack(v.z);
      if (shade) {
        const s = shade.getX(i);
        colors[k] = Math.min(65535, r * s); colors[k + 1] = Math.min(65535, g * s); colors[k + 2] = Math.min(65535, b * s);
      } else {
        colors[k] = r; colors[k + 1] = g; colors[k + 2] = b;
      }
      if (rm) { group.rm[j * 2] = rough; group.rm[j * 2 + 1] = metal; }
    }
    return this;
  }

  build(parent) {
    const out = [];
    for (const group of this.groups.values()) {
      const { mat, cast, receive } = group;
      const merged = group.geometry();
      // A copy with vertex colours on, so a material shared with unmerged meshes is left alone.
      const vc = mat.vertexColors ? mat : Object.assign(mat.clone(), { vertexColors: true, onBeforeCompile: mat.onBeforeCompile });
      const m = new THREE.Mesh(merged, vc);
      m.castShadow = cast; m.receiveShadow = receive;
      m.matrixAutoUpdate = false;
      if (globalThis.__pieceAudit) m.userData.audited = true;
      parent.add(m);
      out.push(m);
    }
    this.groups.clear();
    return out;
  }
}

// tests/audit-world.mjs sets globalThis.__pieceAudit to an array before the game loads: every static piece's
// world box, material and the line that placed it, for finding floating, buried and stray props.
function auditPiece(g, mat) {
  g.computeBoundingBox();
  const b = g.boundingBox, site = (new Error().stack || '').split('\n').slice(2, 7).map((l) => l.replace(/^.*\/src\//, '').replace(/[?][^:]*/, '').replace(/\)$/, '')).join(' < ');
  globalThis.__pieceAudit.push([b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z, mat.name || mat.type, site]);
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
// Transform helper: position, Euler rotation (YXZ), scale.
export function T(x, y, z, ry = 0, rx = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _e.set(rx, ry, rz, 'YXZ');
  return new THREE.Matrix4().compose(_p.set(x, y, z), _q.setFromEuler(_e), _s.set(sx, sy, sz));
}
void _m;

// Box whose UVs are in metres (times `scale`), so tiling textures keep their real size on any box.
export function boxUV(w, h, d, scale = 1) {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv;
  // Face order: +x, -x, +y, -y, +z, -z (4 vertices each).
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) {
    const i = f * 4 + k;
    uv.setXY(i, uv.getX(i) * dims[f][0] * scale, uv.getY(i) * dims[f][1] * scale);
  }
  return g;
}

// Plane with UVs in metres.
export function planeUV(w, h, scale = 1, sx = 1, sy = 1) {
  const g = new THREE.PlaneGeometry(w, h, sx, sy);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w * scale, uv.getY(i) * h * scale);
  return g;
}

// Lumpy foliage blob: a displaced icosphere.
export function blobGeometry(r, detail = 2, seed = 1, amp = 0.22) {
  let g = new THREE.IcosahedronGeometry(r, detail);
  g.deleteAttribute('normal'); g.deleteAttribute('uv');
  g = mergeVertices(g);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  const uvs = [];
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = Math.sin(v.x * 9.1 / r + seed) * Math.sin(v.y * 7.3 / r + seed * 2.1) * Math.sin(v.z * 8.7 / r + seed * 0.7);
    v.multiplyScalar(1 + amp * n);
    p.setXYZ(i, v.x, v.y, v.z);
    uvs.push(Math.atan2(v.z, v.x) / Math.PI * 2 * r * 2, Math.acos(THREE.MathUtils.clamp(v.y / (r * (1 + amp)), -1, 1)) * r * 2);
  }
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.computeVertexNormals();
  return g;
}
