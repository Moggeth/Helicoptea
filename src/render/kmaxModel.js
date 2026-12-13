// src/render/kmaxModel.js
// Procedural miniature intermeshing-rotor heavy-lift helicopter (K-MAX style), THREE r169.
// Units metres, +Y up, nose -Z, X right. Fixed shapes are merged per part + material.
import * as THREE from 'three';
import { KMAX_PARTS, HUBS, CANT, RADIUS } from '../sim/kmax.js';

const PI = Math.PI;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);

// ---------------------------------------------------------------- geometry helpers
function xf(g, p, r, s) {
  p = p || [0, 0, 0]; r = r || [0, 0, 0]; s = s || [1, 1, 1];
  _m.compose(_p.set(p[0], p[1], p[2]), _q.setFromEuler(_e.set(r[0], r[1], r[2])), _s.set(s[0], s[1], s[2]));
  return g.applyMatrix4(_m);
}
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cyl = (rt, rb, h, seg = 12, open = false, ts = 0, tl = 2 * PI) =>
  new THREE.CylinderGeometry(rt, rb, h, seg, 1, open, ts, tl);
const sph = (r, ws = 16, hs = 12, ps = 0, pl = 2 * PI, ts = 0, tl = PI) =>
  new THREE.SphereGeometry(r, ws, hs, ps, pl, ts, tl);

function rod(a, b, r, seg = 6, rTop = r) {
  const A = V(a[0], a[1], a[2]), d = V(b[0], b[1], b[2]).sub(A);
  const L = d.length();
  const g = new THREE.CylinderGeometry(rTop, r, L, seg, 1);
  g.translate(0, L / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(_up, d.normalize()));
  return g.translate(A.x, A.y, A.z);
}
const tube = (pts, r, closed = false, seg = 26) =>
  new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, closed), seg, r, 4, closed);

// half-cylinder arch running along Z (upper half), elliptical section
function archZ(rx, ry, len, cx, cy, cz, seg = 18) {
  const g = cyl(1, 1, len, seg, false, PI / 2, PI);
  g.rotateX(PI / 2); g.scale(rx, ry, 1); g.translate(cx, cy, cz);
  return g;
}
// side profile (z,y points) extruded symmetrically across X with bevel
function sideExtrude(pts, depth, bev) {
  const sh = new THREE.Shape(pts.map(p => new THREE.Vector2(p[0], p[1])));
  const g = new THREE.ExtrudeGeometry(sh, {
    depth, bevelEnabled: bev > 0, bevelThickness: bev, bevelSize: bev * 0.75,
    bevelSegments: 2, curveSegments: 6,
  });
  g.rotateY(-PI / 2); g.translate(depth / 2, 0, 0);
  return g;
}
function rivets(list, pts, r = 0.00035) {
  for (const p of pts) list.push(new THREE.OctahedronGeometry(r, 0).translate(p[0], p[1], p[2]));
}

function mergeGeoms(list) {
  let n = 0;
  const parts = list.map(g => {
    const h = g.index ? g.toNonIndexed() : g;
    if (h !== g) g.dispose();
    if (!h.attributes.normal) h.computeVertexNormals();
    n += h.attributes.position.count;
    return h;
  });
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  let o = 0;
  for (const h of parts) {
    pos.set(h.attributes.position.array, o);
    nor.set(h.attributes.normal.array, o);
    o += h.attributes.position.count * 3;
    h.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return out;
}

// Accumulates geometry per base material, emits one mesh per material.
class Kit {
  constructor() { this.map = new Map(); }
  add(mat, ...geoms) {
    let a = this.map.get(mat);
    if (!a) this.map.set(mat, (a = []));
    a.push(...geoms);
    return this;
  }
  list(mat) { let a = this.map.get(mat); if (!a) this.map.set(mat, (a = [])); return a; }
  into(group, origin, matFor) {
    for (const [base, geoms] of this.map) {
      if (!geoms.length) continue;
      const g = mergeGeoms(geoms);
      if (origin) g.translate(-origin[0], -origin[1], -origin[2]);
      g.computeBoundingSphere();
      const mat = matFor ? matFor(base) : base;
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = group.name + ':' + base.name;
      mesh.castShadow = !mat.transparent;
      mesh.receiveShadow = !mat.transparent;
      if (mat.transparent) mesh.renderOrder = 2;
      group.add(mesh);
    }
    return group;
  }
}

// ---------------------------------------------------------------- materials
function makeMaterials() {
  const S = (name, color, roughness, metalness, extra = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
    m.name = name;
    return m;
  };
  const L = (name, color, intensity) => S(name, color, 0.3, 0, { emissive: color, emissiveIntensity: intensity });
  return {
    yellow: S('yellow', 0xf2b50c, 0.42, 0.05),
    black: S('black', 0x17181b, 0.62, 0.1),
    frame: S('frame', 0x24262a, 0.45, 0.35),
    glass: S('glass', 0x1b6a68, 0.05, 0.25, { transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide }),
    steel: S('steel', 0xb9bdc3, 0.28, 0.9),
    darkMetal: S('darkMetal', 0x3b3e43, 0.45, 0.7),
    rubber: S('rubber', 0x121212, 0.88, 0),
    burnt: S('burnt', 0x4d3d31, 0.5, 0.75),
    grille: S('grille', 0x0b0c0e, 0.8, 0.2),
    suit: S('suit', 0x4a5a3c, 0.85, 0),
    helmet: S('helmet', 0xe9e6dc, 0.35, 0.05),
    visor: S('visor', 0x0e1316, 0.08, 0.6),
    panel: S('panel', 0x2a2d31, 0.7, 0.2),
    red: S('red', 0xb3231c, 0.5, 0.05),
    blade: S('blade', 0x2b2e32, 0.55, 0.3),
    tip: S('tip', 0xf4f1e6, 0.45, 0.05),
    lightR: L('lightR', 0xff2a1a, 1.4),
    lightG: L('lightG', 0x22ff66, 1.2),
    lightW: L('lightW', 0xfff6dd, 1.3),
    blur: S('blur', 0x2a2c30, 0.6, 0.2, { transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide }),
    blurTip: S('blurTip', 0xf4f1e6, 0.5, 0, { transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide }),
  };
}
// each part owns its own material instances (scorch one part without touching others)
function ownedMaterials() {
  const cache = new Map();
  return base => {
    let m = cache.get(base);
    if (!m) { m = base.clone(); m.name = base.name; m.userData = { owned: true }; cache.set(base, m); }
    return m;
  };
}

// ---------------------------------------------------------------- parts (world coords)
const CK = { c: [0, 0.002, -0.049], r: [0.0135, 0.0185, 0.023] };

function buildCockpit(k, M) {
  const [cx, cy, cz] = CK.c, [rx, ry, rz] = CK.r;
  k.add(M.glass, xf(sph(1, 30, 18, 0, 2 * PI, 0, PI * 0.66), CK.c, null, [rx, ry, rz]));
  k.add(M.yellow, xf(sph(1, 30, 7, 0, 2 * PI, PI * 0.6, PI * 0.4), CK.c, null, [rx * 1.025, ry * 1.025, rz * 1.025]));
  k.add(M.black, xf(sph(1, 30, 1, 0, 2 * PI, PI * 0.6, PI * 0.035), CK.c, null, [rx * 1.033, ry * 1.033, rz * 1.033]));

  // structural frames
  const F = k.list(M.frame), fr = 0.00052;
  const ell = (x, y, z, kk = 1.012) => V(cx + x * rx * kk, cy + y * ry * kk, cz + z * rz * kk);
  for (const z0 of [-0.62, 0.02, 0.62]) {
    const s = Math.sqrt(1 - z0 * z0), pts = [];
    for (let i = 0; i <= 14; i++) { const a = -0.32 + (PI + 0.64) * i / 14; pts.push(ell(s * Math.cos(a), s * Math.sin(a), z0)); }
    F.push(tube(pts, fr));
  }
  const bow = (ux) => {
    const s = Math.sqrt(1 - ux * ux), pts = [];
    for (let i = 0; i <= 14; i++) { const a = -0.3 + (PI * 0.92 + 0.3) * i / 14; pts.push(ell(ux, s * Math.sin(a), -s * Math.cos(a))); }
    F.push(tube(pts, fr));
  };
  bow(0); bow(0.62); bow(-0.62);
  { const s = Math.sqrt(1 - 0.09), pts = [];
    for (let i = 0; i < 24; i++) { const t = 2 * PI * i / 24; pts.push(ell(s * Math.sin(t), -0.3, s * Math.cos(t), 1.03)); }
    F.push(tube(pts, 0.0006, true, 40)); }
  // door hinge/handles
  for (const sx of [-1, 1]) F.push(xf(box(0.0006, 0.0008, 0.003), [sx * 0.0128, -0.004, -0.040]));

  // pilot
  const suit = k.list(M.suit);
  suit.push(xf(box(0.0085, 0.0095, 0.0055), [0, -0.0012, -0.0435], [0.12, 0, 0]));
  suit.push(cyl(0.0014, 0.0016, 0.003, 8).translate(0, 0.005, -0.0455));
  for (const sx of [-1, 1]) {
    const sh = [sx * 0.0047, 0.0025, -0.0442], el = [sx * 0.0063, -0.002, -0.0500];
    const hand = sx > 0 ? [0.0025, -0.004, -0.054] : [-0.006, -0.005, -0.050];
    suit.push(rod(sh, el, 0.0011), rod(el, hand, 0.001));
    const hip = [sx * 0.0028, -0.0062, -0.046], knee = [sx * 0.0032, -0.0042, -0.0565], foot = [sx * 0.003, -0.0115, -0.0615];
    suit.push(rod(hip, knee, 0.0014), rod(knee, foot, 0.0012));
    k.add(M.black, xf(box(0.0022, 0.0018, 0.0042), [foot[0], foot[1] - 0.0008, foot[2] - 0.001]));
    k.add(M.helmet, xf(sph(0.0009, 6, 4), hand));
  }
  k.add(M.helmet, xf(sph(0.0037, 14, 10), [0, 0.0098, -0.0468]));
  k.add(M.visor, xf(sph(0.0039, 12, 6, PI * 1.5 - 0.85, 1.7, PI * 0.33, PI * 0.28), [0, 0.0098, -0.0468]));
  // seat, floor, panel, controls
  k.add(M.black,
    xf(box(0.011, 0.014, 0.002), [0, 0.0005, -0.0395], [-0.12, 0, 0]),
    xf(box(0.011, 0.002, 0.009), [0, -0.0078, -0.0445]),
    xf(box(0.017, 0.0012, 0.005), [0, 0.0012, -0.0618]),
    rod([0.0025, -0.012, -0.0525], [0.0025, -0.004, -0.054], 0.0005),
    rod([-0.006, -0.010, -0.044], [-0.006, -0.005, -0.050], 0.0005));
  k.add(M.panel,
    xf(box(0.016, 0.006, 0.003), [0, -0.0022, -0.0628], [-0.45, 0, 0]),
    xf(box(0.019, 0.0015, 0.03), [0, -0.0128, -0.051]));
  for (const gx of [-0.0045, 0, 0.0045]) k.add(M.tip, xf(cyl(0.001, 0.001, 0.0004, 8), [gx, -0.0018, -0.0612], [PI / 2 - 0.45, 0, 0]));

  // nose fittings: pitot, landing light, mirror, steps
  k.add(M.steel,
    rod([0, -0.0105, -0.0705], [0, -0.0108, -0.080], 0.00045, 5),
    rod([-0.0125, -0.003, -0.064], [-0.0175, -0.006, -0.069], 0.0004, 4),
    xf(cyl(0.0022, 0.0022, 0.0006, 10), [-0.0178, -0.0062, -0.0693], [PI / 2, 0.5, 0]),
    xf(box(0.004, 0.0006, 0.0018), [-0.014, -0.0165, -0.040]),
    xf(box(0.004, 0.0006, 0.0018), [0.014, -0.0165, -0.040]));
  k.add(M.lightW, xf(cyl(0.0018, 0.0018, 0.0006, 10), [0, -0.0168, -0.061], [0.5, 0, 0]));
  // tub rivets
  const rv = [];
  for (let i = 0; i < 26; i++) {
    const t = 2 * PI * i / 26, s = Math.sqrt(1 - 0.36);
    rv.push([cx + s * Math.sin(t) * rx * 1.03, cy - 0.6 * ry * 1.03, cz + s * Math.cos(t) * rz * 1.03]);
  }
  rivets(k.list(M.yellow), rv);
}

function buildFuselage(k, M) {
  const prof = [[-0.025, -0.016], [-0.019, -0.019], [0.006, -0.019], [0.019, -0.006],
    [0.022, 0.003], [0.022, 0.011], [0.012, 0.020], [-0.025, 0.020]];
  k.add(M.yellow, sideExtrude(prof, 0.015, 0.0035));
  // sculpted tail cone into the boom
  k.add(M.yellow, xf(rod([0, 0.005, 0.016], [0, 0.0062, 0.044], 0.0092, 16, 0.006), null, null, [1, 1, 1]));
  // black diagonal industrial bands + panel lines + stencils
  const B = k.list(M.black);
  for (const sx of [-1, 1]) {
    const x = sx * 0.0113;
    B.push(xf(box(0.0006, 0.006, 0.030), [x, -0.004, -0.008], [-0.75, 0, 0]));
    B.push(xf(box(0.0006, 0.006, 0.026), [x, -0.004, 0.007], [-0.75, 0, 0]));
    B.push(xf(box(0.0003, 0.0003, 0.040), [sx * 0.0111, 0.0125, -0.004]));
    B.push(xf(box(0.0003, 0.0075, 0.0003), [sx * 0.0111, 0.0162, -0.018]));
    B.push(xf(box(0.0003, 0.0075, 0.0003), [sx * 0.0111, 0.0162, 0.009]));
    for (let i = 0; i < 3; i++) B.push(xf(box(0.0003, 0.0007, i === 1 ? 0.007 : 0.0045), [sx * 0.0112, 0.0175 - i * 0.0013, -0.006]));
    k.add(M.red, xf(box(0.0003, 0.0018, 0.003), [sx * 0.0112, 0.0165, 0.0035]));
    const rv = [];
    for (let z = -0.024; z <= 0.010; z += 0.0028) rv.push([sx * 0.0113, 0.0185, z]);
    for (let y = -0.016; y <= 0.017; y += 0.0028) rv.push([sx * 0.0113, y, -0.0235]);
    rivets(k.list(M.steel), rv);
    // grab step
    k.add(M.steel, xf(box(0.0008, 0.0006, 0.004), [sx * 0.0118, -0.012, -0.020]));
  }
  // belly cargo hook at [0,-.022,0], belly beacon, antenna
  k.add(M.darkMetal, xf(box(0.004, 0.003, 0.007), [0, -0.0205, 0]));
  k.add(M.steel, xf(new THREE.TorusGeometry(0.0017, 0.00055, 5, 12, PI * 1.45), [0, -0.0235, 0], [0, PI / 2, -PI * 0.2]));
  k.add(M.lightR, xf(sph(0.0012, 8, 4, 0, 2 * PI, PI / 2, PI / 2), [0, -0.0214, -0.014]));
  k.add(M.black, rod([0, -0.0212, 0.012], [0, -0.0275, 0.0165], 0.0003, 4));
}

function buildEngines(k, M) {
  k.add(M.yellow, archZ(0.0115, 0.010, 0.034, 0, 0.012, 0.025, 20));
  k.add(M.yellow, xf(box(0.022, 0.009, 0.034), [0, 0.0075, 0.025]));
  const B = k.list(M.black);
  B.push(archZ(0.0118, 0.0103, 0.0025, 0, 0.012, 0.040, 20));
  for (const sx of [-1, 1]) {
    const x = sx * 0.0111;
    for (const z of [0.019, 0.027, 0.035]) B.push(xf(box(0.0005, 0.0028, 0.011), [x, 0.0075, z], [-0.75, 0, 0]));
    // intake grilles
    k.add(M.grille, xf(sph(1, 12, 6), [sx * 0.0114, 0.0155, 0.013], null, [0.0012, 0.0035, 0.0045]));
    k.add(M.steel, xf(new THREE.TorusGeometry(1, 0.12, 4, 16), [sx * 0.0116, 0.0155, 0.013], [0, PI / 2, 0], [0.0045, 0.0035, 0.004]));
    // louvres
    for (let i = 0; i < 5; i++) k.add(M.grille, xf(box(0.0006, 0.0006, 0.0055), [sx * 0.0112, 0.0152 - i * 0.0012, 0.031]));
    // latches + bleed pipes
    for (const z of [0.014, 0.024, 0.034]) k.add(M.steel, xf(box(0.0005, 0.0012, 0.002), [sx * 0.0112, 0.0042, z]));
    k.add(M.burnt, rod([sx * 0.0085, 0.017, 0.038], [sx * 0.0105, 0.0215, 0.042], 0.0011, 8));
    // NO STEP stencil
    for (let i = 0; i < 2; i++) B.push(xf(box(0.0004, 0.0006, 0.005 - i * 0.0015), [sx * 0.0072, 0.0198 - i * 0.0012, 0.020], [0, 0, sx * 0.85]));
  }
  // exposed turbine exhaust
  k.add(M.burnt, rod([0, 0.0165, 0.036], [0, 0.0262, 0.044], 0.0036, 14, 0.0033));
  k.add(M.grille, rod([0, 0.018, 0.0372], [0, 0.0265, 0.0443], 0.0028, 12, 0.0027));
  k.add(M.steel, rod([0, 0.0175, 0.0368], [0, 0.0195, 0.0384], 0.004, 14));
  // rear oil-cooler grille + beacon
  k.add(M.grille, xf(box(0.016, 0.006, 0.0008), [0, 0.0075, 0.0423]));
  k.add(M.black, cyl(0.0012, 0.0014, 0.0012, 10).translate(0, 0.0224, 0.016));
  k.add(M.lightR, xf(sph(0.0012, 10, 5, 0, 2 * PI, 0, PI / 2), [0, 0.0229, 0.016]));
  const rv = [];
  for (let z = 0.010; z <= 0.040; z += 0.003) rv.push([0, 0.0221, z]);
  rivets(k.list(M.yellow), rv);
}

function buildTailBoom(k, M) {
  const a = [0, 0.0058, 0.040], b = [0, 0.0105, 0.108];
  k.add(M.yellow, rod(a, b, 0.0058, 14, 0.0034));
  k.add(M.yellow, xf(sph(0.0034, 10, 6), b));
  const lerp = t => [0, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const rAt = t => 0.0058 + (0.0034 - 0.0058) * t;
  for (const t of [0.22, 0.48, 0.74]) {
    const p0 = lerp(t - 0.03), p1 = lerp(t + 0.03);
    k.add(M.black, rod(p0, p1, rAt(t - 0.03) + 0.0002, 14, rAt(t + 0.03) + 0.0002));
  }
  // stencils, antenna, rivets
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 2; i++) k.add(M.black, xf(box(0.0003, 0.0008, 0.010 - i * 0.004), [sx * 0.0047, 0.0086 - i * 0.0013, 0.064 + i * 0.002]));
    const rv = [];
    for (let t = 0.04; t < 0.98; t += 0.06) { const p = lerp(t); rv.push([sx * rAt(t) * 0.72, p[1] + rAt(t) * 0.7, p[2]]); }
    rivets(k.list(M.steel), rv, 0.0003);
  }
  k.add(M.black, xf(box(0.0005, 0.004, 0.003), [0, 0.0145, 0.060], [0.35, 0, 0]));
  k.add(M.lightW, xf(sph(0.0009, 8, 6), [0, 0.0105, 0.1115]));
}

function buildFin(k, M) {
  const P = [[-0.009, 0.011], [0.002, 0.035], [0.006, 0.037], [0.009, 0.036], [0.010, 0.030],
    [0.009, 0.004], [0.007, -0.003], [0.003, -0.003], [-0.001, 0.006], [-0.009, 0.009]]
    .map(([u, y]) => [0.111 + u, y]);
  k.add(M.yellow, sideExtrude(P, 0.002, 0.0005));
  // shark-fin chevrons
  for (const sx of [-1, 1]) for (const z of [0.1095, 0.1135]) {
    k.add(M.black, xf(box(0.0004, 0.016, 0.0024), [sx * 0.0017, 0.022, z], [0.43, 0, 0]));
  }
  // horizontal stabiliser + endplates
  k.add(M.yellow, xf(box(0.036, 0.0014, 0.010), [0, 0.0115, 0.112], [0, 0, 0]));
  k.add(M.black, xf(box(0.036, 0.0016, 0.0016), [0, 0.0115, 0.1075]));
  for (const sx of [-1, 1]) {
    const ep = sideExtrude([[-0.004, -0.004], [0.003, -0.004], [0.005, 0.007], [-0.001, 0.007]].map(([u, y]) => [0.112 + u, 0.0115 + y]), 0.0008, 0.0003);
    k.add(M.yellow, ep.translate(sx * 0.018, 0, 0));
    k.add(sx < 0 ? M.lightR : M.lightG, xf(sph(0.0008, 8, 6), [sx * 0.0186, 0.0118, 0.1085]));
  }
  // tail bumper
  k.add(M.steel, rod([0, -0.001, 0.116], [0, -0.0045, 0.121], 0.0005, 5), xf(box(0.002, 0.0008, 0.003), [0, -0.0048, 0.121]));
}

function wheel(k, M, c, width) {
  k.add(M.rubber, xf(new THREE.TorusGeometry(0.0044, 0.0017, 8, 18), c, [0, PI / 2, 0], [1, 1, width]));
  k.add(M.steel, xf(cyl(0.0031, 0.0031, 0.0034 * width, 12), c, [0, 0, PI / 2]));
  k.add(M.darkMetal, xf(cyl(0.0012, 0.0012, 0.0042 * width, 8), c, [0, 0, PI / 2]));
}
function buildMainGear(k, M, s) {
  const c = [s * 0.028, -0.034, 0.012], ax = [s * 0.0255, -0.0315, 0.012];
  wheel(k, M, c, 1);
  const top = [s * 0.0102, -0.008, 0.012], mid = [s * 0.018, -0.0198, 0.012];
  k.add(M.black, rod(top, mid, 0.0016, 8));
  k.add(M.steel, rod(mid, ax, 0.0011, 8));
  k.add(M.black,
    rod([s * 0.0102, -0.016, 0.002], ax, 0.0008, 6),
    rod([s * 0.0102, -0.016, 0.022], ax, 0.0008, 6));
  k.add(M.darkMetal, xf(box(0.003, 0.0045, 0.0045), [s * 0.0252, -0.0335, 0.012]));
}
function buildNoseGear(k, M) {
  const c = [0, -0.034, -0.050];
  wheel(k, M, c, 0.85);
  for (const sx of [-1, 1]) k.add(M.steel, rod([sx * 0.0028, -0.034, -0.050], [sx * 0.0028, -0.0262, -0.0495], 0.0006, 6));
  k.add(M.darkMetal, xf(box(0.0075, 0.0016, 0.003), [0, -0.026, -0.0495]));
  k.add(M.steel, rod([0, -0.026, -0.0495], [0, -0.0195, -0.048], 0.0011, 8));
  k.add(M.black, rod([0, -0.021, -0.0483], [0, -0.0155, -0.047], 0.0015, 8));
  k.add(M.black, rod([0, -0.0245, -0.049], [0, -0.0168, -0.036], 0.0007, 6));
}

function mastPt(i, L) {
  const s = i === 0 ? 1 : -1, h = HUBS[i];
  return [h[0] + s * L * Math.sin(CANT), h[1] - L * Math.cos(CANT), h[2]];
}
function buildMast(k, M) {
  k.add(M.yellow, archZ(0.0125, 0.0105, 0.026, 0, 0.020, 0, 20));
  k.add(M.black, archZ(0.0128, 0.0108, 0.003, 0, 0.020, -0.0105, 20));
  k.add(M.grille, new THREE.CircleGeometry(1, 14, 0, PI).scale(0.009, 0.0068, 1).rotateY(PI).translate(0, 0.0205, -0.0132));
  for (let i = 0; i < 2; i++) {
    const rz = i === 0 ? CANT : -CANT;
    k.add(M.darkMetal, rod(mastPt(i, 0.030), mastPt(i, 0.003), 0.0016, 10));
    k.add(M.black, xf(cyl(0.0019, 0.0032, 0.004, 12), mastPt(i, 0.0245), [0, 0, rz]));
    k.add(M.steel, xf(cyl(0.0046, 0.0046, 0.0012, 16), mastPt(i, 0.011), [0, 0, rz]));
    k.add(M.darkMetal, xf(cyl(0.0034, 0.0034, 0.0016, 12), mastPt(i, 0.0125), [0, 0, rz]));
  }
  const rv = [];
  for (let z = -0.011; z <= 0.011; z += 0.0027) for (const sx of [-1, 1]) rv.push([sx * 0.0125, 0.0205, z]);
  rivets(k.list(M.yellow), rv);
}

// rotor head (spin-group local, Y = mast axis)
function buildHub(k, M) {
  k.add(M.darkMetal, cyl(0.0042, 0.0042, 0.004, 14), box(0.022, 0.0026, 0.0034),
    cyl(0.0015, 0.0015, 0.007, 8).translate(0, -0.0045, 0));
  k.add(M.steel, xf(sph(0.0026, 10, 5, 0, 2 * PI, 0, PI / 2), [0, 0.002, 0]),
    xf(box(0.0012, 0.0012, 0.003), [0.006, -0.0018, 0.0025]),
    xf(box(0.0012, 0.0012, 0.003), [-0.006, -0.0018, -0.0025]));
}
// blade group local: midspan at origin, span along +X (root at -R/2)
function buildBlade(k, M, trailing) {
  const x0 = -RADIUS / 2, x1 = RADIUS / 2, chord = 0.0085;
  k.add(M.steel, xf(box(0.010, 0.0022, 0.006), [x0 + 0.011, 0, 0]));
  const a = x0 + 0.014, b = x1 - 0.011;
  k.add(M.blade, xf(box(b - a, 0.0011, chord), [(a + b) / 2, 0, 0]));
  k.add(M.tip, xf(box(x1 - b, 0.00112, chord), [(b + x1) / 2, 0, 0]));
  const fx = x1 - 0.036;
  k.add(M.blade, xf(box(0.013, 0.0005, 0.0032), [fx, 0, trailing * (chord / 2 + 0.0027)]),
    xf(box(0.0008, 0.0004, 0.0028), [fx - 0.004, 0, trailing * (chord / 2 + 0.0012)]),
    xf(box(0.0008, 0.0004, 0.0028), [fx + 0.004, 0, trailing * (chord / 2 + 0.0012)]));
}

const BUILDERS = {
  cockpit: buildCockpit, fuselage: buildFuselage, engines: buildEngines, tailBoom: buildTailBoom,
  fin: buildFin, gearL: (k, M) => buildMainGear(k, M, -1), gearR: (k, M) => buildMainGear(k, M, 1),
  gearN: buildNoseGear, mast: buildMast,
};
const hide = (obj, key, value) => Object.defineProperty(obj, key, { value, enumerable: false, configurable: true, writable: true });

// ---------------------------------------------------------------- public API
export function buildKmax() {
  const M = makeMaterials();
  const model = new THREE.Group();
  model.name = 'kmax';
  const parts = {};

  // rotors: canted parent at hub -> spin group -> hub + blades
  const rotors = [];
  for (let i = 0; i < 2; i++) {
    const cant = new THREE.Group();
    cant.name = 'rotorCant' + i;
    cant.position.set(HUBS[i][0], HUBS[i][1], HUBS[i][2]);
    cant.rotation.z = i === 0 ? CANT : -CANT;
    const spin = new THREE.Group();
    spin.name = 'rotorSpin' + i;
    const hk = new Kit(); buildHub(hk, M);
    const hubG = new THREE.Group(); hubG.name = 'rotorHub' + i;
    hk.into(hubG, null, ownedMaterials());
    spin.add(hubG);
    cant.add(spin);
    const bm = ownedMaterials();
    const blur = new THREE.Mesh(new THREE.RingGeometry(0.012, RADIUS - 0.011, 48, 1).rotateX(-PI / 2), bm(M.blur));
    const blurTip = new THREE.Mesh(new THREE.RingGeometry(RADIUS - 0.011, RADIUS, 48, 1).rotateX(-PI / 2), bm(M.blurTip));
    blur.name = 'rotorBlur' + i; blurTip.name = 'rotorBlurTip' + i;
    for (const b of [blur, blurTip]) { b.renderOrder = 3; b.castShadow = false; b.receiveShadow = false; cant.add(b); }
    hide(spin.userData, 'blurRings', [blur, blurTip]);
    model.add(cant);
    rotors.push(spin);
  }

  for (const p of KMAX_PARTS) {
    const g = new THREE.Group();
    g.name = p.name;
    g.userData.part = p.name;
    const mats = ownedMaterials();
    if (p.blade) {
      const { rotor, k } = p.blade;
      g.userData.blade = { rotor, k };
      const kit = new Kit(); buildBlade(kit, M, rotor ? -1 : 1);
      kit.into(g, null, mats);
      g.position.set(k ? -RADIUS / 2 : RADIUS / 2, 0, 0);
      g.rotation.y = k ? PI : 0;
      rotors[rotor].add(g);
    } else {
      const pos = p.pos;
      g.position.set(pos[0], pos[1], pos[2]);
      const build = BUILDERS[p.name];
      if (build) { const kit = new Kit(); build(kit, M); kit.into(g, pos, mats); }
      model.add(g);
    }
    parts[p.name] = g;
  }

  model.userData.cableAttach = [0, -0.022, 0];
  hide(model.userData, 'parts', parts);
  hide(model.userData, 'rotors', rotors);
  for (const m of Object.values(M)) m.dispose(); // base templates unused after cloning
  return model;
}

// Detached copy of one part, centred at the part origin; owns cloned materials.
// Optional scorch 0..1 darkens the copy's materials toward char.
export function cloneKmaxPart(model, name, scorch = 0.52) {
  const src = model && model.userData.parts && model.userData.parts[name];
  if (!src) return null;
  const out = src.clone(true); // geometry shared, userData plain only
  out.name = name + 'Debris';
  out.position.set(0, 0, 0);
  out.rotation.set(0, 0, 0);
  out.scale.set(1, 1, 1);
  const cache = new Map(), char = new THREE.Color(0x1a1512);
  out.traverse(o => {
    if (!o.isMesh) return;
    let m = cache.get(o.material);
    if (!m) {
      m = o.material.clone();
      m.name = o.material.name;
      m.userData = { disposeOwned: true };
      if (m.emissive) { m.emissive.set(0xff5a1a); m.emissiveIntensity = 0; }
      if (scorch > 0 && m.color) {
        m.color.lerp(char, Math.min(1, scorch));
        if (m.emissive) m.emissiveIntensity *= 1 - Math.min(1, scorch);
        m.roughness = Math.min(1, m.roughness + 0.4 * scorch);
      }
      cache.set(o.material, m);
    }
    o.material = m;
  });
  out.userData.embers = [...cache.values()].filter(m => m.emissive);
  out.userData.emberScale = 0.38;
  return out;
}

// Miniature sugar tongs. Origin = cube centre in grip position; cable at y=.030.
export function buildTongs() {
  const M = makeMaterials(), mats = ownedMaterials();
  const root = new THREE.Group();
  root.name = 'tongs';
  const PIV = 0.022;

  const fixed = new Kit();
  fixed.add(M.yellow, xf(cyl(0.0042, 0.0042, 0.0095, 18), [0, PIV, 0], [PI / 2, 0, 0]),
    xf(box(0.0065, 0.003, 0.006), [0, 0.0255, 0]));
  fixed.add(M.black,
    xf(cyl(0.0044, 0.0044, 0.0012, 18), [0, PIV, 0.003], [PI / 2, 0, 0]),
    xf(cyl(0.0044, 0.0044, 0.0012, 18), [0, PIV, -0.003], [PI / 2, 0, 0]),
    xf(box(0.0011, 0.0034, 0.0062), [-0.0016, 0.0255, 0], [0, 0, 0.6]),
    xf(box(0.0011, 0.0034, 0.0062), [0.0016, 0.0255, 0], [0, 0, 0.6]));
  fixed.add(M.steel, xf(cyl(0.0016, 0.0016, 0.0115, 10), [0, PIV, 0], [PI / 2, 0, 0]),
    xf(new THREE.TorusGeometry(0.0014, 0.0005, 6, 14), [0, 0.0281, 0]));
  const piv = new THREE.Group(); piv.name = 'tongsPivot';
  fixed.into(piv, null, mats);
  root.add(piv);

  const PT = [[0, 0], [0.0055, -0.003], [0.0100, -0.0085], [0.0114, -0.0155], [0.0106, -0.0225]];
  const PAD = [0.0093, -0.0225], PAD_OFF = 0.00125; // pad centre, centre-to-contact offset
  const R = Math.hypot(PAD[0], PAD[1]), PHI = Math.atan2(PAD[1], PAD[0]);
  const arms = [];
  for (const s of [1, -1]) {
    const k = new Kit(), zo = s * 0.0017;
    for (let i = 0; i < PT.length - 1; i++) {
      const a = PT[i], b = PT[i + 1], dx = s * (b[0] - a[0]), dy = b[1] - a[1];
      const L = Math.hypot(dx, dy) + 0.0012;
      k.add(M.steel, xf(box(0.0018, L, 0.0032), [s * (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, zo], [0, 0, Math.atan2(-dx, dy)]));
    }
    k.add(M.steel, xf(box(0.0012, 0.0078, 0.0062), [s * (PAD[0] + 0.0012), PAD[1], 0]));
    k.add(M.rubber, xf(box(0.0016, 0.0075, 0.0058), [s * PAD[0], PAD[1], 0]));
    for (const dy of [-0.0025, 0, 0.0025]) k.add(M.rubber, xf(box(0.0005, 0.0009, 0.0058), [s * (PAD[0] - 0.001), PAD[1] + dy, 0]));
    const arm = new THREE.Group();
    arm.name = s > 0 ? 'tongsJawR' : 'tongsJawL';
    arm.position.set(0, PIV, 0);
    k.into(arm, null, mats);
    root.add(arm);
    arms.push(arm);
  }

  const setGrip = (f) => {
    f = Math.min(1, Math.max(0, +f || 0));
    const gap = 0.038 + (0.016 - 0.038) * f;
    const t = Math.min(R, gap / 2 + PAD_OFF);
    const th = -PHI - Math.acos(t / R);
    arms[0].rotation.z = th;
    arms[1].rotation.z = -th;
    root.userData.grip = f;
    root.userData.gap = gap;
  };
  root.userData.cableAttach = [0, 0.030, 0];
  hide(root.userData, 'setGrip', setGrip);
  hide(root.userData, 'jaws', arms);
  setGrip(0);
  for (const m of Object.values(M)) m.dispose();
  return root;
}
