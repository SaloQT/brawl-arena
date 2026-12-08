// Shared material factory: toon shading with intentionally placed boundaries, unlit baked
// materials for the stage, bloom-reserved emissive accents, and an ortho-friendly rim patch.
//
// Colour pipeline: lit materials stay under the bloom threshold (see BLOOM_THRESHOLD) and only
// `emissive()` accents exceed it, so bloom is reserved for accents instead of washing the image.

import * as THREE from 'three';

/** Reference player colours (Brawl_Arena_Online.html `PAL`), kept in order. */
export const PLAYER_COLORS = [
  0xff5a4e, 0x4e8bff, 0xffd43b, 0x51d88a, 0xb36bff, 0xff9f43, 0x2ee6d6, 0xff6bd6,
];

/** Luminance above which the bloom pass picks a pixel up (linear, pre-tone-map). */
export const BLOOM_THRESHOLD = 1.5;

/** Default emissive intensity for accents; comfortably above BLOOM_THRESHOLD. */
export const ACCENT_INTENSITY = 2.4;

const DEFAULT_RIM_DIR = [0.62, 0.62, 0.48];

export function createMaterials() {
  const cache = new Map();
  const gradientMaps = new Map();
  const disposables = new Set();

  /**
   * 1D ramp for MeshToonMaterial. `steps` texels over [0,1] of (N·L * 0.5 + 0.5), so the
   * boundaries between texels are the shading boundaries on the model.
   */
  function gradientMap(steps = 3) {
    if (gradientMaps.has(steps)) return gradientMaps.get(steps);
    const n = Math.max(2, Math.min(8, steps | 0));
    // Dark / mid / light with a wide lit band: readable silhouettes, no muddy half-tones.
    const data = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const v = n === 2 ? (i === 0 ? 0.46 : 1) : 0.34 + 0.66 * Math.pow(t, 0.85);
      data[i] = Math.round(255 * Math.min(1, v));
    }
    const tex = new THREE.DataTexture(data, n, 1, THREE.RedFormat);
    tex.colorSpace = THREE.NoColorSpace; // data, not colour
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    gradientMaps.set(steps, tex);
    disposables.add(tex);
    return tex;
  }

  const keyOf = (kind, color, opts) => kind + '|' + color + '|' + JSON.stringify(opts, (k, v) => (v && v.isTexture ? v.uuid : v));

  /**
   * Lit cel material. opts: { steps, rim:{color,power,strength,dir}|false, emissive, emissiveIntensity,
   * transparent, opacity, vertexColors, side, flatShading, name }
   */
  function toon(color, opts = {}) {
    const { rim: rimOpts, steps = 3, name, ...rest } = opts;
    const key = keyOf('toon', color, { ...rest, steps, rim: rimOpts || null });
    if (cache.has(key)) return cache.get(key);
    const mat = new THREE.MeshToonMaterial({ color, gradientMap: gradientMap(steps), ...rest });
    if (name) mat.name = name;
    if (rimOpts !== false) rim(mat, rimOpts || {});
    cache.set(key, mat);
    disposables.add(mat);
    return mat;
  }

  /** Unlit material for baked-shaded geometry. opts as MeshBasicMaterial parameters. */
  function flat(color, opts = {}) {
    const { name, ...rest } = opts;
    const key = keyOf('flat', color, rest);
    if (cache.has(key)) return cache.get(key);
    const mat = new THREE.MeshBasicMaterial({ color, ...rest });
    if (name) mat.name = name;
    cache.set(key, mat);
    disposables.add(mat);
    return mat;
  }

  /**
   * Unlit accent that exceeds the bloom threshold. `intensity` >= ACCENT_INTENSITY blooms;
   * pass 1.0 for a bright accent that must stay crisp.
   */
  function emissive(color, intensity = ACCENT_INTENSITY, opts = {}) {
    const { name, ...rest } = opts;
    const key = keyOf('emissive', color, { intensity, ...rest });
    if (cache.has(key)) return cache.get(key);
    const c = new THREE.Color(color).multiplyScalar(intensity);
    const mat = new THREE.MeshBasicMaterial({ color: c, toneMapped: false, ...rest });
    if (name) mat.name = name;
    cache.set(key, mat);
    disposables.add(mat);
    return mat;
  }

  /**
   * Local rim highlight for a straight-on orthographic camera. View space is fixed, so the
   * rim is `pow(1 - normal.z, power)` masked towards one side: chamfered silhouettes catch a
   * highlight line without any per-view work.
   */
  function rim(material, opts = {}) {
    const { color = 0xffffff, power = 2.2, strength = 0.55, dir = DEFAULT_RIM_DIR } = opts;
    const uniforms = {
      uRimColor: { value: new THREE.Color(color).multiplyScalar(strength) },
      uRimPower: { value: power },
      uRimDir: { value: new THREE.Vector3(dir[0], dir[1], dir[2]).normalize() },
    };
    material.userData.rim = uniforms;
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform vec3 uRimColor;\nuniform float uRimPower;\nuniform vec3 uRimDir;',
        )
        .replace(
          '#include <opaque_fragment>',
          `{
            vec3 rimN = normalize( normal );
            float rimEdge = 1.0 - clamp( rimN.z, 0.0, 1.0 );
            float rimSide = clamp( dot( rimN, uRimDir ) * 0.5 + 0.5, 0.0, 1.0 );
            outgoingLight += uRimColor * pow( rimEdge, uRimPower ) * rimSide;
          }
          #include <opaque_fragment>`,
        );
    };
    material.customProgramCacheKey = () => 'brawl-rim';
    material.needsUpdate = true;
    return material;
  }

  function dispose() {
    for (const d of disposables) d.dispose();
    disposables.clear();
    cache.clear();
    gradientMaps.clear();
  }

  return {
    toon, flat, emissive, rim, gradientMap, dispose,
    playerColors: PLAYER_COLORS,
    bloomThreshold: BLOOM_THRESHOLD,
    accentIntensity: ACCENT_INTENSITY,
    get size() { return cache.size; },
  };
}

/** Hex int or css string -> hex int, for workers that pass either. */
export function toHex(value) {
  if (typeof value === 'number') return value;
  if (value && value.isColor) return value.getHex();
  return new THREE.Color(value).getHex();
}
