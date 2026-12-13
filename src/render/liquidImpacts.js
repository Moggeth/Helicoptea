import * as THREE from 'three';

// A horizontal patch with a short raised crown that collapses back onto it.
// Rings on water and spreading films on dry surfaces share this single draw.
function contactGeometry() {
  const geo = new THREE.InstancedBufferGeometry();
  const pos = [-1,0,-1, -1,0,1, 1,0,1, 1,0,-1];
  const indices = [0,1,2, 0,2,3];
  const sides = 14;
  for (let i = 0; i < sides; i++) {
    const a = 2 * Math.PI * i / sides, x = Math.cos(a), z = Math.sin(a);
    // Y > 0 identifies the skirt. Alternating lip heights split it into fingers.
    pos.push(x, .01, z, x, i % 2 ? .4 : .84 + .16 * Math.cos(3*a), z);
    const k = 4 + i * 2, next = 4 + ((i + 1) % sides) * 2;
    indices.push(k, k+1, next, next, k+1, next+1);
  }
  geo.setIndex(indices);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return geo;
}

export class LiquidImpacts {
  constructor(scene, lite) {
    this.max = lite ? 64 : 112;
    this.count = 0;
    this.items = Array.from({ length: this.max }, () => ({}));
    const geo = contactGeometry();
    this.attrs = ['centre', 'shape', 'film'].map(name => {
      const attr = new THREE.InstancedBufferAttribute(new Float32Array(this.max * 4), 4);
      geo.setAttribute(name, attr.setUsage(THREE.DynamicDrawUsage));
      return attr;
    });
    geo.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      name: 'liquid-impacts', transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      vertexShader: `
        attribute vec4 centre, shape, film;
        varying vec2 vP, vDir;
        varying vec4 vFilm;
        varying float vAge, vLip;
        void main(){
          vP = position.xz;
          vDir = shape.xy;
          vAge = centre.w;
          vFilm = film;
          vec2 d = vP * shape.zw;
          vec3 p = centre.xyz;
          vLip = position.y;
          if (vLip > 0.) {
            float t = clamp((abs(vAge) - .001) / .082, 0., 1.);
            float lift = 4. * t * (1. - t);
            d *= .55 + .26 * vLip;
            p.y += lift * (vLip - .01) * min(.005, shape.w * .88);
            if (lift == 0.) d = vec2(0.);
          }
          p.xz += d.x * vDir + d.y * vec2(-vDir.y, vDir.x);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);
        }`,
      fragmentShader: `
        varying vec2 vP, vDir;
        varying vec4 vFilm;
        varying float vAge, vLip;
        void main(){
          float r = length(vP);
          vec2 dir = vP / max(.001, r);
          vec2 w = dir.x * vDir + dir.y * vec2(-vDir.y, vDir.x);
          float light = dot(w, vec2(-.64, -.77));
          float aa = clamp(fwidth(r), .025, .35);
          vec3 col;
          float alpha;
          if (vLip > 0.) {
            col = mix(vFilm.rgb, vec3(.92,.98,1.), .28 + .67 * vLip);
            alpha = .6 + .75 * vLip;
          } else if (vAge < 0.) {
            // A thin broken arc catches the sky, with a darker face just behind it.
            float band = max(.055, aa);
            float crest = 1. - smoothstep(0., band, abs(r - .85));
            float trough = 1. - smoothstep(0., band, abs(r - .85 + band));
            float echo = 1. - smoothstep(0., band, abs(r - .53));
            float shine = .18 + .82 * light * light;
            col = mix(vec3(.018,.040,.044), vec3(.94,.99,1.), step(trough, crest + echo));
            alpha = (crest + .52 * trough + .35 * echo) * shine;
          } else {
            // Three- and five-lobed edges, stretched downstream. The moving lip
            // flashes on impact, then relaxes to a translucent patch as it soaks in.
            float c3 = dir.x * (4. * dir.x * dir.x - 3.);
            float s5 = dir.y * (5. + dir.y * dir.y * (16. * dir.y * dir.y - 20.));
            float lip = r - (.80 + .045*c3 + .035*s5 + .06*dir.x);
            float bead = 1. - smoothstep(.0, .16 + aa, abs(lip + .08));
            float fresh = 1. - smoothstep(.02, .30, vAge);
            float glint = bead * smoothstep(.48, .98, light);
            col = mix(vFilm.rgb, vec3(.99,.98,.92), glint * (.36 + .64*fresh));
            alpha = (.49 + .23*bead + .76*glint*fresh) * (1. - smoothstep(-aa, aa, lip));
          }
          gl_FragColor = vec4(col, alpha * vFilm.a);
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.userData.noAO = true;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2.5;
    scene.add(this.mesh);
  }

  add(x, y, z, size, speed, vx, vz, col, ring) {
    const lateral = Math.sqrt(vx * vx + vz * vz);
    const energy = Math.min(1, speed * .66);
    const radius = Math.min(.012, size * (1.6 + 1.34 * energy));
    if (!ring) {
      // Pool touching drops by area, without resetting a mature patch to a dot.
      for (let i = 0; i < this.count; i++) {
        const p = this.items[i];
        if (p.ring || Math.abs(y - p.y) > .002 || (x - p.x)**2 + (z - p.z)**2 > (p.r + radius * .4)**2) continue;
        p.target = Math.min(.017, Math.sqrt(p.target**2 + radius**2));
        p.life = Math.max(p.life, p.age + 3);
        return;
      }
    }
    if (this.count === this.max) return;
    const p = this.items[this.count++];
    p.x = x; p.y = y; p.z = z; p.age = 0; p.ring = ring;
    p.dx = lateral > .001 ? vx / lateral : 1;
    p.dz = lateral > .001 ? vz / lateral : 0;
    p.aspect = ring ? 1 : 1 + Math.min(.6, lateral * .48);
    p.r = size * .5;
    p.target = radius;
    p.life = ring ? .19 + .14 * energy : 6 + 12 * energy;
    // Transparent tea darkens the substrate. Milk leaves a pale film.
    const scatter = Math.max(0, Math.min(1, (col.b - .83) * 11));
    p.red = col.r * (.085 + .64 * scatter);
    p.green = col.g * (.065 + .64 * scatter);
    p.blue = col.b * (.05 + .64 * scatter);
  }

  update(dt) {
    if (!this.count) return;
    const [centre, shape, film] = this.attrs;
    // Under sustained spray, age older patches faster instead of popping the
    // oldest still-wet mark out of existence whenever a drop arrives.
    const pressure = Math.max(0, this.count / this.max - .60) * 28;
    const spread = 1 - Math.exp(-dt * 18);
    for (let i = 0; i < this.count; i++) {
      const p = this.items[i];
      p.age += dt * (p.ring || p.age < .45 ? 1 : 1 + pressure);
      const t = p.age / p.life;
      if (t >= 1) {
        this.items[i] = this.items[--this.count];
        this.items[this.count] = p;
        i--;
        continue;
      }
      let alpha;
      if (p.ring) {
        p.r += .155 * dt;
        alpha = .77 * (1 - t)**2;
      } else {
        p.r += (p.target - p.r) * spread;
        alpha = .59 * Math.min(1, 2 * (1 - t));
      }
      const radius = p.r * (p.ring ? 1 : Math.min(1, (1 - t) * 1.65));
      centre.setXYZW(i, p.x, p.y + .0004, p.z, (p.ring ? -1 : 1) * (p.age + .001));
      shape.setXYZW(i, p.dx, p.dz, radius * p.aspect, radius);
      film.setXYZW(i, p.red, p.green, p.blue, alpha);
    }
    this.mesh.geometry.instanceCount = this.count;
    if (this.count) for (const attr of this.attrs) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, this.count * 4);
      attr.needsUpdate = true;
    }
  }

  clear() { this.count = this.mesh.geometry.instanceCount = 0; }
}
