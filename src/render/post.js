import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';

// Use the resolved depth of the colour pass instead of drawing hundreds of meshes a second time.
// GTAO already reconstructs a normal from the nearest continuous depth slope in each axis. Save it
// beside the scalar AO in the same half-float texel so the 16-tap denoiser never repeats that work.
// Keep the geometry path available for comparisons and if Three changes its shader contracts.
function reuseDepth(ao, target) {
  const gtao = ao.gtaoMaterial, pd = ao.pdMaterial;
  const source = pd.fragmentShader;
  if (!gtao.fragmentShader.includes('gl_FragColor = FRAGMENT_OUTPUT') ||
      !gtao.fragmentShader.includes('vec3 viewNormal = getViewNormal(vUv)') ||
      !source.includes('unpackRGBToNormal(textureLod(tNormal, uv, 0.).rgb)') ||
      !source.includes('sampleTexel.rgb') || !source.includes('texel.rgb')) return false;

  target.depthTexture = new THREE.DepthTexture(target.width, target.height, THREE.UnsignedIntType);
  ao.setGBuffer(target.depthTexture);
  // On a one-pixel silhouette neither neighbour may belong to this surface. A slope spanning
  // foreground and background looks edge-on and leaves a black outline. Fade unreliable normals
  // towards the camera there. Clamp roundoff before GTAO's acos/sqrt at grazing angles.
  gtao.fragmentShader = gtao.fragmentShader
    .replace('vec3 viewNormal = getViewNormal(vUv);', `
      vec3 viewNormal = getViewNormal(vUv);
      vec3 toEye = normalize(-viewPos);
      viewNormal = normalize(mix(toEye, viewNormal, smoothstep(0.02, 0.22, dot(viewNormal, toEye))));
    `)
    .replace('vec2 sinHorizons =', 'cosHorizons = clamp(cosHorizons, -1., 1.); vec2 sinHorizons =');
  gtao.defines.FRAGMENT_OUTPUT = 'vec4(ao, packNormalToRGB(viewNormal))';
  pd.defines.NORMAL_VECTOR_TYPE = 1;
  pd.fragmentShader = source
    .replace('textureLod(tNormal, uv, 0.).rgb', 'textureLod(tDiffuse, uv, 0.).gba')
    .replaceAll('texel.rgb', 'texel.rrr')
    .replaceAll('sampleTexel.rgb', 'sampleTexel.rrr');
  return true;
}

// Ground-truth ambient occlusion (GTAO) tuned for a centimetre-scale world: contact darkening where
// cups, the teapot, the tea bags and the helicopter's skids meet the table. Optional per quality tier.
//
// The chain is kept short because at 4K every full-screen pass costs about a millisecond:
//   1. the scene into a multisampled half-float target,
//   2. AO and denoise at no more than quality.aoMaxHeight lines,
//   3. one pass to the screen that applies the AO, tone maps and converts to sRGB.
// (The stock EffectComposer chain copied the frame, blended the AO in a second pass and tone mapped in a
// third, all into multisampled 4K targets.)
export class Post {
  constructor(renderer, scene, camera, quality) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.quality = quality;
    this.enabled = !!quality.ao;
    this.aoScale = 1;
    // Without AO the scene normally goes straight to the screen. While the hook camera is running it goes
    // through the half-float target as well: the hook camera renders into a target, and three.js picks a
    // different shader variant for a material drawn to a target (no tone mapping, linear output) than to
    // the screen, so alternating the two re-selected the program of every material twice a frame.
    this.viaTarget = false;
    this.target = null;
    this.output = null;
    this.ao = null;
    if (this.enabled) this.build(quality);
  }

  // Whether the world is drawn in linear light this frame (the depth cues blend to match).
  get linear() { return this.enabled || this.viaTarget; }

  ensureTarget() {
    if (this.target) return;
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: this.quality.antialias ? 4 : 0 });
    // The output pass outlives a released target (keeping its compiled program): point it at the new one.
    if (this.output) this.output.material.uniforms.tDiffuse.value = this.target.texture;
    else this.output = new FullScreenQuad(this.outputMaterial());
    this.setSize(innerWidth, innerHeight);
  }

  // Free the target while nothing draws through it (no AO); ensureTarget() makes it again when needed.
  releaseTarget() {
    if (this.enabled || !this.target) return;
    this.target.dispose();
    this.target = null;
  }

  // Build the output pass's program without allocating the full-screen target (phones: otherwise it
  // compiles mid-flight, the first time the hook camera runs).
  warmOutput() {
    if (!this.output) this.output = new FullScreenQuad(this.outputMaterial());
    this.renderer.compile(this.output._mesh, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1));
  }

  build(quality) {
    const r = this.renderer;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    this.target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: quality.antialias ? 4 : 0 });
    const ao = new GTAOPass(this.scene, this.camera, size.x, size.y);
    ao.output = GTAOPass.OUTPUT.Off; // compute the denoised AO only; the output pass below applies it
    ao.updateGtaoMaterial({ radius: 0.12, distanceExponent: 1.3, thickness: 0.06, scale: 1.9, samples: quality.aoSamples || 16, distanceFallOff: 1.0, screenSpaceRadius: false });
    ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, radiusExponent: 1.5, rings: 2, samples: 16 });
    ao.gtaoRenderTarget.depthBuffer = ao.pdRenderTarget.depthBuffer = false;
    this.depthAO = quality.depthAO !== false && reuseDepth(ao, this.target);
    this.ao = ao;
    this.output = new FullScreenQuad(this.outputMaterial());
    if (this.depthAO) return;
    // Transparent and effect-only objects (tea, rotor blur, particles, decals, glass, points, lines) must not
    // occlude. The list of them is gathered by walking the scene a few times a second rather than twice
    // every frame (the stock pass walks it and fills a Map per frame).
    const hidden = [], wasVisible = [];
    let age = Infinity;
    const gather = () => {
      hidden.length = 0;
      this.scene.traverse((o) => {
        if (o.isPoints || o.isLine || (o.isMesh && (o.userData.noAO || (o.material && (Array.isArray(o.material) ? o.material.some((m) => m.transparent) : o.material.transparent))))) hidden.push(o);
      });
      age = 0;
    };
    ao.overrideVisibility = () => {
      if (++age > 20) gather();
      wasVisible.length = hidden.length;
      for (let i = 0; i < hidden.length; i++) { wasVisible[i] = hidden[i].visible; hidden[i].visible = false; }
    };
    ao.restoreVisibility = () => { for (let i = 0; i < hidden.length; i++) hidden[i].visible = wasVisible[i]; };
  }

  outputMaterial() {
    const ao = this.ao;
    return new THREE.RawShaderMaterial({
      name: 'HeliOutput',
      uniforms: { tDiffuse: { value: this.target ? this.target.texture : null }, tAO: { value: ao ? ao.pdRenderTarget.texture : null }, intensity: { value: 1 }, toneMappingExposure: { value: 1 } },
      defines: ao ? { USE_AO: '' } : {},
      vertexShader: /* glsl */`
        precision highp float;
        uniform mat4 modelViewMatrix;
        uniform mat4 projectionMatrix;
        attribute vec3 position;
        attribute vec2 uv;
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */`
        precision highp float;
        uniform sampler2D tDiffuse;
        uniform sampler2D tAO;
        uniform float intensity;
        #include <tonemapping_pars_fragment>
        #include <colorspace_pars_fragment>
        varying vec2 vUv;
        void main() {
          gl_FragColor = texture2D(tDiffuse, vUv);
          #ifdef USE_AO
          gl_FragColor.rgb *= mix(vec3(1.0), texture2D(tAO, vUv).rgb, intensity);
          #endif
          gl_FragColor.rgb = ACESFilmicToneMapping(gl_FragColor.rgb);
          gl_FragColor = sRGBTransferOETF(gl_FragColor);
        }`,
      depthTest: false, depthWrite: false,
    });
  }

  setSize(w, h) {
    if (!this.target) return;
    const pr = this.renderer.getPixelRatio();
    const W = Math.max(1, Math.floor(w * pr)), H = Math.max(1, Math.floor(h * pr));
    this.target.setSize(W, H);
    if (!this.ao) return;
    // AO at no more than aoMaxHeight lines: it is a soft, denoised term, so a 4K screen gets it at half
    // resolution (a quarter of the pixels) and the output pass upsamples it without visible loss.
    const s = this.quality.aoMaxHeight ? Math.min(1, this.quality.aoMaxHeight / H) : 1;
    this.aoScale = s;
    this.ao.setSize(Math.max(1, Math.round(W * s)), Math.max(1, Math.round(H * s)));
  }

  render() {
    const r = this.renderer;
    if (!this.enabled && !this.viaTarget) { r.render(this.scene, this.camera); return; }
    this.ensureTarget();
    r.setRenderTarget(this.target);
    r.render(this.scene, this.camera);
    if (this.enabled) this.ao.render(r, null, this.target);
    this.output.material.uniforms.toneMappingExposure.value = r.toneMappingExposure;
    r.setRenderTarget(null);
    this.output.render(r);
  }
}
