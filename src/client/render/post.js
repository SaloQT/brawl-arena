// Post-processing: RenderPass -> optional UnrealBloomPass (accents only) -> OutputPass.
// The image must read with every pass except OutputPass disabled; `setBloom(false)` is that
// configuration, and `renderer.setDirect(true)` bypasses the composer altogether.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { BLOOM_THRESHOLD } from './materials.js';

const BLOOM_STRENGTH = 0.25;
const BLOOM_RADIUS = 0.45;

export function createPost(renderer, tier) {
  let composer = null;
  let renderPass = null;
  let bloomPass = null;
  let outputPass = null;
  let target = null;
  let current = null;
  const size = new THREE.Vector2(1, 1);

  function build(next) {
    dispose();
    current = next;
    renderer.getDrawingBufferSize(size);
    target = new THREE.WebGLRenderTarget(Math.max(1, size.x), Math.max(1, size.y), {
      type: THREE.HalfFloatType, // linear HDR so accents can exceed the bloom threshold
      samples: Math.max(0, next.msaa | 0),
      depthBuffer: true,
      stencilBuffer: false,
    });
    target.texture.colorSpace = THREE.LinearSRGBColorSpace;
    composer = new EffectComposer(renderer, target);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(size.x, size.y);

    renderPass = new RenderPass(new THREE.Scene(), new THREE.OrthographicCamera());
    composer.addPass(renderPass);

    if (next.bloom) {
      bloomPass = new UnrealBloomPass(
        new THREE.Vector2(Math.max(1, size.x * next.bloomScale), Math.max(1, size.y * next.bloomScale)),
        BLOOM_STRENGTH,
        BLOOM_RADIUS,
        BLOOM_THRESHOLD,
      );
      composer.addPass(bloomPass);
    }
    outputPass = new OutputPass();
    composer.addPass(outputPass);
  }

  function setSize(cssW, cssH, ratio) {
    if (!composer) return;
    composer.setPixelRatio(ratio);
    composer.setSize(cssW, cssH);
  }

  function setTier(next) {
    if (current && current.id === next.id && current.msaa === next.msaa && current.bloom === next.bloom && current.bloomScale === next.bloomScale) return;
    build(next);
  }

  function render(scene, camera) {
    if (!composer) build(current || tier);
    renderPass.scene = scene;
    renderPass.camera = camera;
    composer.render();
  }

  function dispose() {
    if (composer) {
      for (const pass of composer.passes) pass.dispose?.();
      composer.renderTarget1?.dispose();
      composer.renderTarget2?.dispose();
      if (target && target !== composer.renderTarget1 && target !== composer.renderTarget2) target.dispose();
    }
    composer = null;
    renderPass = null;
    bloomPass = null;
    outputPass = null;
    target = null;
  }

  build(tier);

  return {
    get bloom() { return !!bloomPass; },
    get passes() { return composer ? composer.passes.map((p) => p.constructor.name) : []; },
    setSize,
    setTier,
    render,
    dispose,
  };
}
