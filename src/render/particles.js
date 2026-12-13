import * as THREE from 'three';

// Fixed-size particle pool rendered as one Points draw call. CPU-integrated; bounded by construction.
export class ParticlePool {
  constructor(max, { additive = false, soft = true, liquid = false } = {}) {
    this.max = max;
    this.liquid = liquid;
    this.count = 0;
    this.p = new Float32Array(max * 3);
    this.v = new Float32Array(max * 3);
    this.c = new Float32Array(max * 4);
    this.s = new Float32Array(max);
    this.life = new Float32Array(max);
    this.age = new Float32Array(max);
    this.kind = new Uint8Array(max);
    this.size0 = new Float32Array(max);
    this.size1 = new Float32Array(max);
    this.col0 = new Float32Array(max * 3);
    this.col1 = new Float32Array(max * 3);
    this.alpha0 = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.p, 3).setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.c, 4).setUsage(THREE.DynamicDrawUsage);
    this.sizeAttr = new THREE.BufferAttribute(this.s, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('color', this.colAttr);
    geo.setAttribute('size', this.sizeAttr);
    this.uploads = [this.posAttr, this.colAttr, this.sizeAttr];
    if (liquid) {
      // Reuse the integrator's buffers. Mist and ballistic drops still share one draw.
      for (const [name, array, width] of [['velocity', this.v, 3], ['kind', this.kind, 1]]) {
        const attr = new THREE.BufferAttribute(array, width).setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute(name, attr);
        this.uploads.push(attr);
      }
    }
    geo.setDrawRange(0, 0);
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { uScale: { value: 800 } },
      defines: liquid ? { LIQUID: 1 } : {},
      vertexShader: `
        attribute float size; attribute vec4 color; varying vec4 vColor; uniform float uScale;
        #ifdef LIQUID
        attribute vec3 velocity; attribute float kind;
        varying vec3 vStreak;
        #endif
        void main(){ vColor = color; vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float px = size * uScale / -mv.z;
          #ifdef LIQUID
          vStreak = vec3(0.);
          if (kind > .5) {
            // Project the trajectory into this camera. Drops seen end-on stay round.
            vec3 v = mat3(modelViewMatrix) * velocity;
            vec2 dir = v.xy - mv.xy * (v.z / mv.z);
            float speed = length(dir);
            float stretch = 1. + min(1.8, speed * 1.05);
            vStreak = vec3(speed > .001 ? dir / speed : vec2(1., 0.), stretch);
            px = max(2.45, px * 1.14) * stretch;
          }
          #endif
          gl_PointSize = clamp(px, 1.0, 256.0); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `
        varying vec4 vColor;
        #ifdef LIQUID
        varying vec3 vStreak;
        #endif
        void main(){ vec2 d = gl_PointCoord - 0.5; float r = dot(d, d) * 4.0;
          float a = ${soft ? 'exp(-r * 3.0) * (1.0 - r)' : 'step(r, 1.0)'};
          vec3 rgb = vColor.rgb;
          #ifdef LIQUID
          if (vStreak.z > 0.) {
            vec2 p = d * vec2(2., -2.);
            vec2 axis = vStreak.xy;
            vec2 q = axis * dot(p, axis);
            p = q + (p - q) * vStreak.z;
            r = dot(p, p);
            if (r >= 1.) discard;
            // Dark refracted edge against linen, sky and a pin light against dark water.
            float sky = smoothstep(-.35, .55, p.y - .25*p.x);
            vec2 h = p - vec2(-.26, .28);
            rgb = mix(rgb * (.64 - .48*r), vec3(.91,.97,1.), .60*sky);
            rgb += vec3(1.6,1.56,1.42) * max(0., 1. - 4.2*dot(h,h));
            a = 1. - smoothstep(.60, 1., r);
          }
          #endif
          if (a <= 0.002) discard;
          gl_FragColor = vec4(rgb, vColor.a * a);
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 4 : 3;
  }

  // o: { p:[x,y,z], v:[x,y,z], life, size0, size1, col0:[r,g,b], col1, alpha, grav, drag, kind }
  emit(o) {
    let i = this.count;
    if (i >= this.max) {
      // Replace the oldest-looking particle (largest age fraction) to stay bounded.
      let best = 0, bestF = -1;
      for (let k = 0; k < this.max; k += 7) { const f = this.age[k] / this.life[k]; if (f > bestF) { bestF = f; best = k; } }
      i = best;
    } else this.count++;
    this.p[i * 3] = o.p[0]; this.p[i * 3 + 1] = o.p[1]; this.p[i * 3 + 2] = o.p[2];
    this.v[i * 3] = o.v[0]; this.v[i * 3 + 1] = o.v[1]; this.v[i * 3 + 2] = o.v[2];
    this.life[i] = o.life; this.age[i] = o.delay ? -o.delay : 0;
    this.size0[i] = o.size0; this.size1[i] = o.size1 ?? o.size0;
    this.col0.set(o.col0, i * 3); this.col1.set(o.col1 || o.col0, i * 3);
    this.alpha0[i] = o.alpha ?? 1;
    this.grav[i] = o.grav ?? 0; this.drag[i] = o.drag ?? 0;
    this.kind[i] = o.kind ?? 0;
    // A landing callback can emit into a slot that has already been stepped this frame.
    this.s[i] = this.size0[i];
    this.c.set(o.col0, i * 4);
    this.c[i * 4 + 3] = this.liquid && this.kind[i] ? this.alpha0[i] : 0;
  }

  // onLand(x,y,z,size,speed,vx,vz,r,g,b) gets the incoming drop, including its direction and tint.
  update(frameDt, floorFn, windFn, onLand, confine) {
    if (!this.count) return;
    const wv = this._wv || (this._wv = { x: 0, y: 0, z: 0, set(a, b, c) { this.x = a; this.y = b; this.z = c; return this; }, addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; } });
    // Walk backwards so the swapped-in tail has already run. Retire before onLand so
    // secondary droplets can reuse the slot without being stepped twice or truncated.
    for (let i = this.count - 1; i >= 0; i--) {
      // Jets break up throughout the frame. Integrate only the time since birth
      // so even a slow frame has flecks just peeling off the waterline.
      const dt = this.age[i] < 0 ? Math.max(0, frameDt + this.age[i]) : frameDt;
      this.age[i] += frameDt;
      if (this.age[i] >= this.life[i]) {
        this.copy(--this.count, i);
        continue;
      }
      const k = i * 3;
      const dr = Math.exp(-this.drag[i] * dt);
      this.v[k] *= dr; this.v[k + 1] = this.v[k + 1] * dr - this.grav[i] * dt; this.v[k + 2] *= dr;
      if (windFn) {
        // Light particles (smoke, steam, dust) ride the rotor wash; heavy ones (sparks, drops) barely.
        const c = Math.min(1, dt * (this.kind[i] === 1 ? 0.6 : 4.5));
        windFn(this.p[k], this.p[k + 1], this.p[k + 2], wv);
        this.v[k] += (wv.x - this.v[k]) * c * (wv.x !== 0 ? 1 : 0);
        this.v[k + 1] += wv.y * c * 0.6;
        this.v[k + 2] += (wv.z - this.v[k + 2]) * c * (wv.z !== 0 ? 1 : 0);
      }
      this.p[k] += this.v[k] * dt; this.p[k + 1] += this.v[k + 1] * dt; this.p[k + 2] += this.v[k + 2] * dt;
      if (floorFn && this.kind[i] === 1) {
        if (confine) confine(this.p, this.v, k, dt);
        const fy = floorFn(this.p[k], this.p[k + 2]);
        if (this.p[k + 1] < fy) {
          if (onLand) {
            const x = this.p[k], z = this.p[k + 2], size = this.size0[i];
            const vx = this.v[k], speed = -this.v[k + 1], vz = this.v[k + 2];
            const r = this.col0[k], g = this.col0[k + 1], b = this.col0[k + 2];
            this.copy(--this.count, i);
            onLand(x, fy, z, size, speed, vx, vz, r, g, b);
            continue;
          }
          this.p[k + 1] = fy; this.v[k + 1] *= -0.35; this.v[k] *= 0.6; this.v[k + 2] *= 0.6;
        }
      }
      const t = this.age[i] / this.life[i];
      this.s[i] = this.size0[i] + (this.size1[i] - this.size0[i]) * t;
      const c0 = this.col0, c1 = this.col1;
      this.c[i * 4] = c0[k] + (c1[k] - c0[k]) * t;
      this.c[i * 4 + 1] = c0[k + 1] + (c1[k + 1] - c0[k + 1]) * t;
      this.c[i * 4 + 2] = c0[k + 2] + (c1[k + 2] - c0[k + 2]) * t;
      this.c[i * 4 + 3] = this.alpha0[i] * (this.liquid && this.kind[i] === 1
        ? Math.min(1, (1 - t) * 5)
        : Math.min(1, this.age[i] / 0.06) * (1 - t) * (1 - t * 0.3));
    }
    const n = this.count;
    this.points.geometry.setDrawRange(0, n);
    // Only the live prefix can be drawn. Empty pools do not upload anything; when a pool wakes again
    // the whole new live prefix is refreshed, including particles emitted by landing callbacks.
    if (n) for (const attr of this.uploads) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, n * attr.itemSize);
      attr.needsUpdate = true;
    }
  }

  copy(from, to) {
    if (from === to) return;
    for (let a = 0; a < 3; a++) {
      this.p[to * 3 + a] = this.p[from * 3 + a]; this.v[to * 3 + a] = this.v[from * 3 + a];
      this.col0[to * 3 + a] = this.col0[from * 3 + a]; this.col1[to * 3 + a] = this.col1[from * 3 + a];
    }
    for (let a = 0; a < 4; a++) this.c[to * 4 + a] = this.c[from * 4 + a];
    this.s[to] = this.s[from]; this.life[to] = this.life[from]; this.age[to] = this.age[from];
    this.size0[to] = this.size0[from]; this.size1[to] = this.size1[from]; this.alpha0[to] = this.alpha0[from];
    this.grav[to] = this.grav[from]; this.drag[to] = this.drag[from]; this.kind[to] = this.kind[from];
  }

  clear() { this.count = 0; this.points.geometry.setDrawRange(0, 0); }
}
