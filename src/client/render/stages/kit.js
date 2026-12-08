// Shared stage toolkit: baked-shading geometry builder, parallax layers, platform
// construction from stage data, instancing and disposal.
//
// Conventions (docs/CONTRACT.md + shell's ctx):
//  * world x/y == simulation x/y, y up. A platform rect is its min corner plus w/h, so the
//    walkable surface is the TOP of the rect (y + h). Nothing is ever drawn above that line
//    and nothing is drawn outside the rect's x extent at the lip: visible lips == collision.
//  * The camera is orthographic and looks down -Z, so Z only decides paint order. Walkable
//    bodies sit behind the fighter plane (z < 0) so a fighter can never be hidden by its own
//    platform; decorative layers go through `ctx.parallax` (never the walkable meshes).
//  * Shading is baked into vertex colours (key + fill + rim + haze), so stages need no
//    dynamic lights and no shadow maps.

export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a, b, t) => a + (b - a) * t;
const norm3 = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** Multiply a colour (hex or [r,g,b] linear) by an intensity, for bloom-reserved accents. */
export function hot(c, k) {
  const v = Array.isArray(c) ? c : null;
  if (v) return [v[0] * k, v[1] * k, v[2] * k];
  return { __mul: k, base: c };
}

// Paint order inside one merged mesh is insertion order, so build back to front.
export class Builder {
  constructor(kit, opts = {}) {
    this.kit = kit;
    this.p = [];
    this.n = [];
    this.c = [];
    this.o = Object.assign({ amb: 0.68, key: 0.5, fill: 0.1, rim: 0, haze: 0, hazeColor: null }, opts);
    this.keyDir = norm3(this.o.keyDir || [-0.5, 0.78, 0.42]);
    this.fillDir = norm3(this.o.fillDir || [0.62, -0.08, 0.5]);
  }

  color(c) {
    if (Array.isArray(c)) return c;
    if (c && typeof c === 'object' && c.__mul != null) {
      const b = this.color(c.base);
      return [b[0] * c.__mul, b[1] * c.__mul, b[2] * c.__mul];
    }
    let v = this.kit._cc.get(c);
    if (!v) {
      const col = new this.kit.T.Color(c);
      v = [col.r, col.g, col.b];
      this.kit._cc.set(c, v);
    }
    return v;
  }

  shade(nx, ny, nz, o) {
    if (o.flat) return 1;
    const k = Math.max(0, nx * this.keyDir[0] + ny * this.keyDir[1] + nz * this.keyDir[2]);
    const f = Math.max(0, nx * this.fillDir[0] + ny * this.fillDir[1] + nz * this.fillDir[2]);
    let s = (o.amb ?? this.o.amb) + (o.key ?? this.o.key) * k + (o.fill ?? this.o.fill) * f;
    if (this.o.rim) s += this.o.rim * Math.max(0, ny) * (1 - Math.max(0, nz));
    return s;
  }

  tri(a, b, c, col, o = {}) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    if (o.flip) { nx = -nx; ny = -ny; nz = -nz; }
    const base = this.color(col);
    const s = this.shade(nx, ny, nz, o);
    const hz = o.haze ?? this.o.haze;
    const hc = this.o.hazeColor != null ? this.color(this.o.hazeColor) : null;
    const g = o.grad;
    const g0 = g ? this.color(g.top) : null, g1 = g ? this.color(g.bottom) : null;
    const ag = o.alphaGrad;
    const push = (v) => {
      let r = base[0], gg = base[1], bl = base[2];
      if (g) {
        const t = clamp01((v[1] - g.y0) / (g.y1 - g.y0));
        r = lerp(g0[0], g1[0], t); gg = lerp(g0[1], g1[1], t); bl = lerp(g0[2], g1[2], t);
      }
      r *= s; gg *= s; bl *= s;
      if (hc && hz > 0) { r = lerp(r, hc[0], hz); gg = lerp(gg, hc[1], hz); bl = lerp(bl, hc[2], hz); }
      let al = o.alpha ?? 1;
      if (ag) al = lerp(ag.a0, ag.a1, clamp01((v[1] - ag.y0) / (ag.y1 - ag.y0)));
      this.p.push(v[0], v[1], v[2]);
      this.n.push(nx, ny, nz);
      this.c.push(r, gg, bl, al);
    };
    push(a); push(b); push(c);
    return this;
  }

  quad(a, b, c, d, col, o) {
    this.tri(a, b, c, col, o);
    this.tri(a, c, d, col, o);
    return this;
  }

  /** Flat rectangle facing +Z. */
  rect(x0, y0, x1, y1, z, col, o) {
    return this.quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], col, o);
  }

  /** Axis-aligned box; `o.top`/`o.bottom`/`o.front`/`o.side` recolour single faces. */
  box(x0, y0, z0, x1, y1, z1, col, o = {}) {
    const top = o.top ?? col, bot = o.bottom ?? col, front = o.front ?? col, side = o.side ?? col;
    if (!o.noBack) this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], col, o);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], side, o);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], side, o);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], bot, o);
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], top, o);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], front, o.frontOpts || o);
    return this;
  }

  /** Box rotated about Y, so two faces read in a straight-on orthographic view. */
  yawBox(cx, cy, cz, w, h, d, yaw, col, o = {}) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const P = (lx, ly, lz) => [cx + lx * c + lz * s, cy + ly, cz - lx * s + lz * c];
    const hw = w / 2, hh = h / 2, hd = d / 2;
    const top = o.top ?? col, bot = o.bottom ?? col, front = o.front ?? col, side = o.side ?? col;
    this.quad(P(hw, -hh, -hd), P(-hw, -hh, -hd), P(-hw, hh, -hd), P(hw, hh, -hd), col, o);
    this.quad(P(hw, -hh, hd), P(hw, -hh, -hd), P(hw, hh, -hd), P(hw, hh, hd), side, o);
    this.quad(P(-hw, -hh, -hd), P(-hw, -hh, hd), P(-hw, hh, hd), P(-hw, hh, -hd), side, o);
    this.quad(P(-hw, -hh, -hd), P(hw, -hh, -hd), P(hw, -hh, hd), P(-hw, -hh, hd), bot, o);
    this.quad(P(-hw, hh, hd), P(hw, hh, hd), P(hw, hh, -hd), P(-hw, hh, -hd), top, o);
    this.quad(P(-hw, -hh, hd), P(hw, -hh, hd), P(hw, hh, hd), P(-hw, hh, hd), front, o);
    return this;
  }

  /** Silhouette strip: profile points (x ascending) down to baseY, with real depth. */
  profile(pts, baseY, z0, z1, col, o = {}) {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      this.quad([a[0], baseY, z1], [b[0], baseY, z1], [b[0], b[1], z1], [a[0], a[1], z1], col, o);
      if (!o.noTop) this.quad([a[0], a[1], z1], [b[0], b[1], z1], [b[0], b[1], z0], [a[0], a[1], z0], o.top ?? col, o);
    }
    if (!o.noSides && pts.length > 1) {
      const f = pts[0], l = pts[pts.length - 1];
      this.quad([f[0], baseY, z0], [f[0], baseY, z1], [f[0], f[1], z1], [f[0], f[1], z0], o.side ?? col, o);
      this.quad([l[0], baseY, z1], [l[0], baseY, z0], [l[0], l[1], z0], [l[0], l[1], z1], o.side ?? col, o);
    }
    return this;
  }

  /** Convex polygon (CCW, [x,y]) extruded along Z. */
  extrude(poly, z0, z1, col, o = {}) {
    for (let i = 1; i < poly.length - 1; i++) {
      this.tri([poly[0][0], poly[0][1], z1], [poly[i][0], poly[i][1], z1], [poly[i + 1][0], poly[i + 1][1], z1], col, o);
    }
    if (!o.noSides) {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        this.quad([a[0], a[1], z1], [b[0], b[1], z1], [b[0], b[1], z0], [a[0], a[1], z0], o.side ?? col, o);
      }
    }
    return this;
  }

  /** Tapered prism: top rect at y1 narrowing to a bottom rect at y0 and receding in Z. */
  taper(x0, x1, y0, y1, zFront, zBack, inset, col, o = {}) {
    const bx0 = x0 + inset, bx1 = x1 - inset, zf = zFront - inset * 0.3;
    this.quad([bx0, y0, zBack], [bx1, y0, zBack], [x1, y1, zBack], [x0, y1, zBack], o.side ?? col, o);
    this.quad([x1, y0, zf], [x1, y0, zBack], [x1, y1, zBack], [x1, y1, zFront], o.side ?? col, o);
    this.quad([x0, y0, zBack], [x0, y0, zf], [x0, y1, zFront], [x0, y1, zBack], o.side ?? col, o);
    this.quad([x0, y1, zFront], [x1, y1, zFront], [x1, y1, zBack], [x0, y1, zBack], o.top ?? col, o);
    this.quad([bx0, y0, zf], [bx1, y0, zf], [x1, y1, zFront], [x0, y1, zFront], col, o);
    return this;
  }

  cyl(cx, y0, y1, cz, r, segs, col, o = {}) {
    const r1 = o.rTop ?? r, ph = o.phase ?? 0;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2 + ph, a1 = ((i + 1) / segs) * Math.PI * 2 + ph;
      this.quad(
        [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r], [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r],
        [cx + Math.cos(a1) * r1, y1, cz + Math.sin(a1) * r1], [cx + Math.cos(a0) * r1, y1, cz + Math.sin(a0) * r1],
        col, o);
    }
    if (o.cap !== false) {
      for (let i = 1; i < segs - 1; i++) {
        const a0 = (i / segs) * Math.PI * 2 + ph, a1 = ((i + 1) / segs) * Math.PI * 2 + ph;
        this.tri([cx + Math.cos(a0) * r1, y1, cz + Math.sin(a0) * r1], [cx + Math.cos(a1) * r1, y1, cz + Math.sin(a1) * r1],
          [cx, y1, cz], o.top ?? col, o);
      }
    }
    return this;
  }

  cone(cx, y0, y1, cz, r, segs, col, o = {}) {
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      this.tri([cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r], [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r],
        [cx + (o.tipX ?? 0), y1, cz], col, o);
    }
    return this;
  }

  /** Faceted crystal (bipyramid with a waist); facets catch different baked light. */
  gem(cx, cy, cz, rx, ry, col, o = {}) {
    const segs = o.segs ?? 6, waist = o.waist ?? 0.28, phase = o.phase ?? 0.4;
    const P = (i, y, k) => {
      const a = (i / segs) * Math.PI * 2 + phase;
      return [cx + Math.cos(a) * rx * k, cy + y, cz + Math.sin(a) * rx * k];
    };
    const ym = ry * (waist - 0.5) * 2;
    for (let i = 0; i < segs; i++) {
      this.quad(P(i, -ry, 0.02), P(i + 1, -ry, 0.02), P(i + 1, ym, 1), P(i, ym, 1), col, o);
      this.tri(P(i, ym, 1), P(i + 1, ym, 1), P(i + 0.5, ry, 0.02), col, o);
    }
    return this;
  }

  disc(cx, cy, z, r, segs, col, o = {}) {
    const c = [cx, cy, z];
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      const p0 = [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, z], p1 = [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, z];
      if (o.inner) {
        const k = o.inner;
        const q0 = [cx + Math.cos(a0) * r * k, cy + Math.sin(a0) * r * k, z];
        const q1 = [cx + Math.cos(a1) * r * k, cy + Math.sin(a1) * r * k, z];
        this.quad(q0, q1, p1, p0, o.edge ?? col, { ...o, flat: true });
        this.tri(c, q0, q1, col, { ...o, flat: true });
      } else {
        this.tri(c, p0, p1, col, { ...o, flat: true });
      }
    }
    return this;
  }

  /** Soft radial glow for additive materials: opaque centre, transparent rim. */
  glow(cx, cy, z, r, segs, col, alphaIn = 0.9, alphaOut = 0) {
    const col3 = this.color(col);
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
      this.p.push(cx, cy, z, cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, z, cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, z);
      this.n.push(0, 0, 1, 0, 0, 1, 0, 0, 1);
      this.c.push(col3[0], col3[1], col3[2], alphaIn, col3[0], col3[1], col3[2], alphaOut, col3[0], col3[1], col3[2], alphaOut);
    }
    return this;
  }

  /** Vertical gradient band (sky, haze sheets, water). */
  band(x0, x1, y0, y1, z, top, bottom, o = {}) {
    return this.quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], top, {
      flat: true, grad: { top, bottom, y0, y1 }, ...o,
    });
  }

  get vertexCount() { return this.p.length / 3; }

  build() {
    const T = this.kit.T;
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new T.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new T.Float32BufferAttribute(this.c, 4));
    return g;
  }
}

// Decorative layers: `follow` is shell's parallax factor (0 = pinned to the world,
// 1 = screen-locked). Walkable geometry never lives here.
const DECO = {
  sky: { follow: 1.0, order: -100, z: -30 },
  far: { follow: 0.8, order: -90, z: -24 },
  mid: { follow: 0.6, order: -80, z: -18 },
  near: { follow: 0.35, order: -70, z: -12 },
  back: { follow: 0.12, order: -60, z: -6 },
};
const DECO_FALLBACK_Z = { sky: -900, far: -700, mid: -500, near: -320, back: -160 };

export function createKit(stageData, ctx) {
  const T = ctx.THREE;
  const group = new T.Group();
  group.name = 'stage:' + (stageData.id || 'unknown');
  const disposables = [];
  const updates = [];
  const _cc = new Map();
  const rand = mulberry32(hashStr(String(stageData.id || 'stage')));
  const rr = (a, b) => a + (b - a) * rand();

  const view = stageData.view || {};
  const blast = stageData.blast || {};
  const bx0 = Math.min(view.minX ?? 0, blast.left ?? 0), bx1 = Math.max(view.maxX ?? 960, blast.right ?? 960);
  const by0 = Math.min(view.minY ?? -540, blast.bottom ?? -720), by1 = Math.max(view.maxY ?? 0, blast.top ?? 260);
  const xl = stageData.size === 'xl';
  const padX = xl ? 900 : 560, padY = xl ? 700 : 460;
  const bounds = { x0: bx0 - padX, x1: bx1 + padX, y0: by0 - padY, y1: by1 + padY };
  const core = { x0: bx0, x1: bx1, y0: by0, y1: by1 };
  const viewRect = { x0: view.minX ?? bx0, x1: view.maxX ?? bx1, y0: view.minY ?? by0, y1: view.maxY ?? by1 };

  const hasParallax = !!(ctx.parallax && typeof ctx.parallax.add === 'function');
  const layers = {};
  for (const [name, def] of Object.entries(DECO)) {
    const g = new T.Group();
    g.name = 'stage-deco:' + name;
    g.position.z = hasParallax ? def.z : DECO_FALLBACK_Z[name];
    if (hasParallax) ctx.parallax.add(g, def.follow);
    else group.add(g);
    layers[name] = { name, group: g, order: def.order, follow: def.follow, z: g.position.z, n: 0 };
  }
  const arenaLayer = { name: 'arena', group, order: 0, n: 0 };
  const foreLayer = { name: 'fore', group, order: 1000, n: 0 };

  const mats = new Map();
  function mat(kind, opts = {}) {
    const key = kind + '|' + JSON.stringify(opts);
    let m = mats.get(key);
    if (m) return m;
    const base = { vertexColors: true, fog: false, side: T.DoubleSide };
    if (kind === 'deco') m = new T.MeshBasicMaterial({ ...base, depthTest: false, depthWrite: false, ...opts });
    else if (kind === 'decoBlend') m = new T.MeshBasicMaterial({ ...base, side: T.FrontSide, depthTest: true, depthWrite: false, transparent: true, ...opts });
    else if (kind === 'decoAdd') m = new T.MeshBasicMaterial({ ...base, side: T.FrontSide, depthTest: false, depthWrite: false, transparent: true, blending: T.AdditiveBlending, ...opts });
    else if (kind === 'arena') m = new T.MeshBasicMaterial({ ...base, depthTest: true, depthWrite: true, side: T.FrontSide, ...opts });
    else if (kind === 'arenaBlend') m = new T.MeshBasicMaterial({ ...base, depthTest: true, depthWrite: false, transparent: true, ...opts });
    else if (kind === 'arenaAdd') m = new T.MeshBasicMaterial({ ...base, side: T.FrontSide, depthTest: false, depthWrite: false, transparent: true, blending: T.AdditiveBlending, ...opts });
    else if (kind === 'fore') m = new T.MeshBasicMaterial({ ...base, depthTest: false, depthWrite: false, ...opts });
    else if (kind === 'foreBlend') m = new T.MeshBasicMaterial({ ...base, side: T.FrontSide, depthTest: false, depthWrite: false, transparent: true, ...opts });
    else throw new Error('stage material kind: ' + kind);
    m.name = 'stage:' + kind;
    disposables.push(m);
    mats.set(key, m);
    return m;
  }

  function layerOf(name) {
    if (name === 'arena') return arenaLayer;
    if (name === 'fore') return foreLayer;
    const L = layers[name];
    if (!L) throw new Error('stage layer: ' + name);
    return L;
  }

  function addMesh(obj, layerName, o = {}) {
    const L = layerOf(layerName);
    L.n++;
    obj.renderOrder = o.order ?? (L.order + (o.sub ?? 0));
    obj.frustumCulled = false;
    obj.name = o.name || (L.name + ':' + L.n);
    L.group.add(obj);
    return obj;
  }

  function mesh(geo, material, layerName, o = {}) {
    const m = new T.Mesh(geo, material);
    if (o.z != null) m.position.z = o.z;
    disposables.push(geo);
    return addMesh(m, layerName, o);
  }

  /** Build one merged mesh from a Builder. `kind` picks the shared material family. */
  function emit(builder, layerName, kind = 'deco', o = {}) {
    if (!builder.vertexCount) return null;
    return mesh(builder.build(), mat(kind, o.mat || {}), layerName, o);
  }

  function builder(layerName, opts) {
    const b = new Builder(kit, opts);
    b.layer = layerName;
    return b;
  }

  /** InstancedMesh from a list of {x,y,z,sx,sy,sz,rx,ry,rz,color}. */
  function instanced(geo, material, list, layerName, o = {}) {
    const im = new T.InstancedMesh(geo, material, list.length);
    const m4 = new T.Matrix4(), q = new T.Quaternion(), e = new T.Euler(), v = new T.Vector3(), s = new T.Vector3();
    const col = new T.Color();
    list.forEach((it, i) => {
      e.set(it.rx || 0, it.ry || 0, it.rz || 0);
      q.setFromEuler(e);
      v.set(it.x || 0, it.y || 0, it.z || 0);
      s.set(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1);
      im.setMatrixAt(i, m4.compose(v, q, s));
      if (it.color != null) { col.set(it.color); im.setColorAt(i, col); }
    });
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.frustumCulled = false;
    disposables.push(geo);
    im.userData.list = list;
    addMesh(im, layerName, o);
    return im;
  }

  const kit = {
    T, ctx, stageData, group, layers, bounds, core, viewRect, rand, rr, xl,
    theme: stageData.theme || {},
    _cc, mat, mesh, emit, builder, instanced, addMesh,
    animate(fn) { updates.push(fn); },
    track(x) { disposables.push(x); return x; },
  };

  kit.update = (dt, time) => {
    if (!hasParallax) {
      const ci = ctx.cameraInfo;
      const cam = ctx.camera;
      const cx = ci ? ci.x : (cam && cam.position ? cam.position.x : 0);
      const cy = ci ? ci.y : (cam && cam.position ? cam.position.y : 0);
      const rx = (viewRect.x0 + viewRect.x1) / 2, ry = (viewRect.y0 + viewRect.y1) / 2;
      for (const L of Object.values(layers)) {
        L.group.position.x = (cx - rx) * L.follow;
        L.group.position.y = (cy - ry) * L.follow;
      }
    }
    for (let i = 0; i < updates.length; i++) updates[i](dt, time);
  };

  kit.dispose = () => {
    for (const L of Object.values(layers)) L.group.removeFromParent();
    for (const d of disposables) { try { d.dispose(); } catch (_) { /* already disposed */ } }
    disposables.length = 0;
    updates.length = 0;
    group.traverse((o) => { if (o.isInstancedMesh) o.dispose(); });
    group.clear();
    group.removeFromParent();
    mats.clear();
  };

  return kit;
}

/** Linear-space blend of two colours, returned as an [r,g,b] the Builder accepts. */
export function mixColor(kit, a, b, t) {
  const b0 = new Builder(kit);
  const ca = b0.color(a), cb = b0.color(b);
  return [lerp(ca[0], cb[0], t), lerp(ca[1], cb[1], t), lerp(ca[2], cb[2], t)];
}

/** Theme colours as hex ints, with fallbacks so an unknown theme still builds. */
export function themeColors(theme, fallback) {
  const hex = (v, d) => (v == null ? d : v);
  return {
    skyTop: hex(theme.sky && theme.sky[0], fallback.skyTop),
    skyBottom: hex(theme.sky && theme.sky[1], fallback.skyBottom),
    soil: theme.soil || fallback.soil,
    top: hex(theme.top, fallback.top),
    hi: hex(theme.hi, fallback.hi),
    ledge: theme.ledge || fallback.ledge,
  };
}

// ---------------------------------------------------------------------------
// Platforms. Every walkable lip is generated from stageData.platforms.
// ---------------------------------------------------------------------------
export function buildPlatforms(kit, look) {
  const plats = kit.stageData.platforms || [];
  const depth = look.depth ?? 26;
  const zF = -3; // front face: always behind the fighter plane
  const zB = zF - depth;
  const capH = look.capH ?? 8;
  const lipH = look.lipH ?? 2.5;

  const solid = kit.builder('arena', { amb: look.amb ?? 0.74, key: look.key ?? 0.4, fill: 0.14, rim: look.rim ?? 0.08 });
  const under = kit.builder('arena', { amb: 0.6, key: 0.3, fill: 0.08 });
  const glow = kit.builder('arena');

  for (let i = 0; i < plats.length; i++) {
    const p = plats[i];
    const x0 = p.x, x1 = p.x + p.w, yT = p.y + p.h, yB = p.y;
    const oneWay = !!p.oneWay;
    const thin = oneWay && p.h <= 24;
    const ch = Math.min(capH, Math.max(2, p.h));

    // Walkable cap: its top edge is exactly the collision line, its x extent exactly the rect.
    solid.box(x0, yT - ch, zB, x1, yT, zF, look.cap, {
      top: look.capTop ?? look.capHi ?? look.cap, front: look.cap, side: look.capDark ?? look.cap,
    });
    solid.rect(x0, yT - lipH, x1, yT, zF + 0.3, look.capHi, { flat: true });
    if (look.capShade) solid.rect(x0, yT - ch, x1, yT - lipH, zF + 0.2, look.capShade, { flat: true });

    const rest = yT - ch - yB;
    // A one-way body with real thickness is drawn as a receding translucent mass under the
    // lip, so a fighter rising through it stays visible and it never reads as a wall. Solid
    // bodies and thin ledges keep an opaque body.
    const translucent = oneWay && !thin && rest > 1.5;
    const bodyB = translucent ? under : solid;
    const bodyZ = translucent ? zF - 1.5 : zF + 0.35;
    if (thin && rest > 0.5) {
      // Thin one-way ledge: the rest of the rect is a plank strip, so the whole 14-unit rect
      // is drawn and it reads as a thin ledge you can rise through and drop through.
      const cols = look.slab || look.body;
      solid.box(x0, yB, zB, x1, yT - ch, zF, cols[1], { top: cols[0], side: cols[1], frontOpts: { grad: { top: cols[0], bottom: cols[1], y0: yT - ch, y1: yB } } });
      if (look.bracket) {
        const nb = Math.max(2, Math.round(p.w / 60));
        for (let k = 0; k < nb; k++) {
          const bx = x0 + (p.w * (k + 0.5)) / nb;
          solid.quad([bx - 5, yB, zB + 1], [bx + 5, yB, zB + 1], [bx + 3, yB - 16, zB - 8], [bx - 3, yB - 16, zB - 8], look.bracket, { flat: true });
        }
      }
    } else if (translucent) {
      const inset = Math.min(rest * 0.55, p.w * 0.22);
      under.taper(x0, x1, yB, yT - ch, zF - 2, zB - depth * 0.6, inset, look.under, {
        alphaGrad: { a0: look.underAlphaTop ?? 0.5, a1: look.underAlpha ?? 0.14, y0: yT - ch, y1: yB },
        top: look.underTop ?? look.under,
      });
    } else if (!oneWay && rest > 0.5) {
      const cols = look.body;
      solid.box(x0, yB, zB, x1, yT - ch, zF, cols[0], {
        frontOpts: { grad: { top: cols[0], bottom: cols[1], y0: yT - ch, y1: yB } },
        top: cols[0], side: cols[1],
      });
    }

    // Baked strata inside the body, never above the lip (they fade with a translucent mass).
    if (look.strata && rest > 30) {
      const n = look.strataCount ?? 3;
      for (let k = 0; k < n; k++) {
        const t = (k + 0.6) / (n + 0.6);
        const sy = lerp(yT - ch, yB, t);
        const sh = Math.max(3, rest * 0.05);
        const inset = (translucent ? Math.min(rest * 0.55, p.w * 0.22) * t : 0) + 6 + kit.rand() * 14;
        if (x1 - inset - (x0 + inset) < 12) continue;
        bodyB.rect(x0 + inset, sy - sh, x1 - inset, sy, bodyZ, look.strata, {
          flat: true, alpha: translucent ? (look.strataAlpha ?? 0.16) : 1,
        });
      }
    }

    // Baked surface detail (pebbles, rivets, bricks); never crosses the lip.
    if (look.detail) {
      const hRest = (thin ? 0 : p.h) - ch - 4;
      if (hRest > 6) {
        const n = Math.max(2, Math.round(p.w / (look.detailEvery ?? 46)));
        for (let k = 0; k < n; k++) {
          const sx = x0 + 8 + kit.rand() * Math.max(1, p.w - 16);
          const sy = yT - ch - 5 - kit.rand() * Math.max(1, hRest - 6);
          const sr = (look.detailSize ?? 3) * (0.6 + kit.rand() * 0.8);
          bodyB.disc(sx, sy, bodyZ + 0.05, sr, 6, look.detail, { flat: true, alpha: translucent ? 0.18 : 1 });
        }
      }
    }

    // Optional emissive lip line, drawn exactly on the collision edge.
    if (look.edge) {
      const eh = look.edgeH ?? 3;
      glow.rect(x0, yT - eh, x1, yT, zF + 0.6, look.edge, { flat: true });
      if (look.edgeGlow) {
        const gh = look.edgeGlowH ?? 12;
        glow.rect(x0, yT - eh - gh, x1, yT - eh, zF + 0.5, look.edge, {
          flat: true, alphaGrad: { a0: 0, a1: look.edgeGlow * 0.35, y0: yT - eh - gh, y1: yT - eh },
        });
      }
    }
  }

  const out = [];
  out.push(kit.emit(solid, 'arena', 'arena', { name: 'arena:platforms', sub: 0 }));
  if (under.vertexCount) out.push(kit.emit(under, 'arena', 'arenaBlend', { name: 'arena:undersides', sub: 1 }));
  if (glow.vertexCount) out.push(kit.emit(glow, 'arena', 'arenaAdd', { name: 'arena:lipglow', sub: 2 }));
  return out.filter(Boolean);
}

/** Sky gradient in the screen-locked layer. */
export function buildSky(kit, top, mid, bottom, o = {}) {
  const b = kit.builder('sky');
  const { x0, x1, y0, y1 } = kit.bounds;
  // The gradient is mapped over the framed view (plus a little slack), not the padded
  // backdrop bounds, so the horizon colour lands where the fight is. Geometry outside the
  // gradient range gets flat filler quads: a clamped vertex gradient would interpolate
  // wrongly across the whole band.
  const gy0 = o.y0 ?? kit.viewRect.y0 - 120, gy1 = o.y1 ?? kit.viewRect.y1 + 120;
  const ym = lerp(gy1, gy0, o.split ?? 0.55);
  b.rect(x0, ym, x1, gy1, 0, top, { flat: true, grad: { top, bottom: mid, y0: gy1, y1: ym } });
  b.rect(x0, gy0, x1, ym, 0, mid, { flat: true, grad: { top: mid, bottom, y0: ym, y1: gy0 } });
  if (y1 > gy1) b.rect(x0, gy1, x1, y1, 0, top, { flat: true });
  if (y0 < gy0) b.rect(x0, y0, x1, gy0, 0, bottom, { flat: true });
  return kit.emit(b, 'sky', 'deco', { name: 'sky:gradient', sub: 0 });
}

/** Soft drifting haze band: cheap depth cue between backdrop layers. */
export function buildHaze(kit, layerName, y, h, color, alpha, speed = 6) {
  const b = kit.builder(layerName);
  const { x0, x1 } = kit.bounds;
  const segs = 8;
  for (let i = 0; i < segs; i++) {
    const xa = lerp(x0, x1, i / segs), xb = lerp(x0, x1, (i + 1) / segs);
    b.quad([xa, y, 0], [xb, y, 0], [xb, y + h * 0.5, 0], [xa, y + h * 0.5, 0], color, {
      flat: true, alphaGrad: { a0: 0, a1: alpha, y0: y, y1: y + h * 0.5 },
    });
    b.quad([xa, y + h * 0.5, 0], [xb, y + h * 0.5, 0], [xb, y + h, 0], [xa, y + h, 0], color, {
      flat: true, alphaGrad: { a0: alpha, a1: 0, y0: y + h * 0.5, y1: y + h },
    });
  }
  const m = kit.emit(b, layerName, 'decoBlend', { name: layerName + ':haze', sub: 2 });
  if (m && speed) {
    const span = x1 - x0;
    kit.animate((dt) => { m.position.x = (m.position.x + dt * speed) % span; });
  }
  return m;
}

/** Unit quad geometry for instanced lights / windows / stars. */
export function quadGeo(kit, w, h, color, o = {}) {
  const b = new Builder(kit, { amb: 1, key: 0, fill: 0 });
  b.rect(-w / 2, -h / 2, w / 2, h / 2, 0, color, { flat: true, ...o });
  return b.build();
}

/** Low-poly blob (cloud puff, boulder, bush) added to an existing Builder. */
export function addBlob(b, cx, cy, cz, rx, ry, col, o = {}) {
  const segs = o.segs ?? 7, rings = o.rings ?? 2, dk = o.depthK ?? 0.6;
  const P = (i, j) => {
    const a = (i / segs) * Math.PI * 2, t = (j / rings) * Math.PI;
    const r = Math.sin(t), y = Math.cos(t);
    return [cx + Math.cos(a) * r * rx, cy + y * ry, cz + Math.sin(a) * r * rx * dk];
  };
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < segs; i++) b.quad(P(i, j + 1), P(i + 1, j + 1), P(i + 1, j), P(i, j), col, o);
  }
  return b;
}

/** Low-poly blob as its own geometry. */
export function blobGeo(kit, rx, ry, col, o = {}) {
  const b = new Builder(kit, { amb: o.amb ?? 0.8, key: o.key ?? 0.35, fill: 0.1 });
  addBlob(b, 0, 0, 0, rx, ry, col, o);
  return b.build();
}
