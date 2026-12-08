// src/sim/data/stages.js
// Arena layout data, transcribed from the design reference Brawl_Arena_Online.html
// (`const STG=[...]`, plus `ground()`, `spawnPt()` and `camUpd()` in the same file).
//
// Plane: x right, y up, units are the reference's pixels, origin as in the reference.
// The reference canvas has y pointing down, so every y here is the reference y negated:
//   y_up = -y_ref
// A platform rect is its min corner plus width/height, so `y` is the underside and
// `y + h` is the walkable top surface (the reference's collision line).
//
// Every platform is one-way (`oneWay: true`), exactly as the reference collides them: its
// `ground()` only ever lands a fighter from above, so ground bodies included are passable
// from below and can be dropped through. `h: 120` still marks the entries the reference
// draws as thick ground bodies and `h: 14` the thin slabs, so the renderer can draw the same
// masses with the same lips.
// TUNED: an earlier pass made the ground bodies solid, which left a fighter under a ground
// body unable to jump up through it and unable to reach the blast line's edge in time to
// recover; that was reverted to the reference's all-one-way collision (coordinator decision).
//
// Pure data: no functions, no imports, no randomness.

export const STAGE_IDS = ['plains', 'towers', 'isles', 'citadel', 'neon', 'crystal', 'forge'];

export const STAGES = {
  // ---- Battle Plains ---- ref 🌤 Battle Plains
  plains: {
    id: 'plains',
    name: 'Battle Plains',
    glyph: '🌤',
    size: 'compact',
    platforms: [
      // ref [230,400,500] ground body
      { id: 'p0', x: 230, y: -520, w: 500, h: 120, oneWay: true, canDrop: false, main: true },
      // ref [290,300,120]
      { id: 'p1', x: 290, y: -314, w: 120, h: 14, oneWay: true, main: false },
      // ref [550,300,120]
      { id: 'p2', x: 550, y: -314, w: 120, h: 14, oneWay: true, main: false },
      // ref [420,200,120]
      { id: 'p3', x: 420, y: -214, w: 120, h: 14, oneWay: true, main: false },
    ],
    // ref spawn region: x in [260, 700] at ref y 40 (spawnPt())
    spawns: [
      { x: 287.5, y: -40 },
      { x: 342.5, y: -40 },
      { x: 397.5, y: -40 },
      { x: 452.5, y: -40 },
      { x: 507.5, y: -40 },
      { x: 562.5, y: -40 },
      { x: 617.5, y: -40 },
      { x: 672.5, y: -40 },
    ],
    // ref blast zone [-150,-260,1110,720] = [left, top, right, bottom] with y down
    blast: { left: -150, right: 1110, top: 260, bottom: -720 },
    // ref view [0,0,960,540] (compact arenas have no view rect: the camera is fixed at the 960x540 canvas)
    view: { minX: 0, maxX: 960, minY: -540, maxY: 0, pad: { x: 0, y: 0 }, minZoom: 1, frame: { above: 70, below: 30 } },
    // ref theme: sky gradient, soil/ledge gradients, top and highlight colours
    theme: {
      backdrop: 'plains',
      refBackdropIndex: null,
      sky: ['#5db8ff', '#dff4ff'],
      soil: ['#8a5a3a', '#4a2f20'],
      top: '#4fbf5a',
      hi: '#9be89f',
      ledge: ['#b98a58', '#7a5230'],
    },
  },
  // ---- Sky Towers ---- ref 🌃 Sky Towers
  towers: {
    id: 'towers',
    name: 'Sky Towers',
    glyph: '🌃',
    size: 'compact',
    platforms: [
      // ref [300,420,360] ground body
      { id: 'p0', x: 300, y: -540, w: 360, h: 120, oneWay: true, canDrop: false, main: true },
      // ref [130,320,120]
      { id: 'p1', x: 130, y: -334, w: 120, h: 14, oneWay: true, main: false },
      // ref [710,320,120]
      { id: 'p2', x: 710, y: -334, w: 120, h: 14, oneWay: true, main: false },
      // ref [390,270,180]
      { id: 'p3', x: 390, y: -284, w: 180, h: 14, oneWay: true, main: false },
      // ref [420,150,120]
      { id: 'p4', x: 420, y: -164, w: 120, h: 14, oneWay: true, main: false },
    ],
    // ref spawn region: x in [260, 700] at ref y 40 (spawnPt())
    // TUNED: the reference spawn range has holes with no platform under them, which would
    // drop a spawning fighter straight to the blast line; each point below is nudged to the
    // nearest x inside the reference range that has ground under it.
    // nudged from: 287.5->293.5, 672.5->666.5
    spawns: [
      { x: 293.5, y: -40 },
      { x: 342.5, y: -40 },
      { x: 397.5, y: -40 },
      { x: 452.5, y: -40 },
      { x: 507.5, y: -40 },
      { x: 562.5, y: -40 },
      { x: 617.5, y: -40 },
      { x: 666.5, y: -40 },
    ],
    // ref blast zone [-150,-260,1110,720] = [left, top, right, bottom] with y down
    blast: { left: -150, right: 1110, top: 260, bottom: -720 },
    // ref view [0,0,960,540] (compact arenas have no view rect: the camera is fixed at the 960x540 canvas)
    view: { minX: 0, maxX: 960, minY: -540, maxY: 0, pad: { x: 0, y: 0 }, minZoom: 1, frame: { above: 70, below: 30 } },
    // ref theme: sky gradient, soil/ledge gradients, top and highlight colours
    theme: {
      backdrop: 'towers',
      refBackdropIndex: null,
      sky: ['#1b0b3d', '#e0728f'],
      soil: ['#6d6d8c', '#34344d'],
      top: '#8d7bd6',
      hi: '#c3b8ff',
      ledge: ['#7d78a8', '#4a4670'],
    },
  },
  // ---- Floating Isles ---- ref 🏝 Floating Isles
  isles: {
    id: 'isles',
    name: 'Floating Isles',
    glyph: '🏝',
    size: 'compact',
    platforms: [
      // ref [110,410,200] ground body
      { id: 'p0', x: 110, y: -530, w: 200, h: 120, oneWay: true, canDrop: false, main: true },
      // ref [650,410,200]
      { id: 'p1', x: 650, y: -424, w: 200, h: 14, oneWay: true, main: false },
      // ref [380,330,200]
      { id: 'p2', x: 380, y: -344, w: 200, h: 14, oneWay: true, main: false },
      // ref [210,220,110]
      { id: 'p3', x: 210, y: -234, w: 110, h: 14, oneWay: true, main: false },
      // ref [640,220,110]
      { id: 'p4', x: 640, y: -234, w: 110, h: 14, oneWay: true, main: false },
      // ref [430,130,100]
      { id: 'p5', x: 430, y: -144, w: 100, h: 14, oneWay: true, main: false },
    ],
    // ref spawn region: x in [260, 700] at ref y 40 (spawnPt())
    // TUNED: the reference spawn range has holes with no platform under them, which would
    // drop a spawning fighter straight to the blast line; each point below is nudged to the
    // nearest x inside the reference range that has ground under it.
    // nudged from: 342.5->326.5, 617.5->633.5
    spawns: [
      { x: 287.5, y: -40 },
      { x: 326.5, y: -40 },
      { x: 397.5, y: -40 },
      { x: 452.5, y: -40 },
      { x: 507.5, y: -40 },
      { x: 562.5, y: -40 },
      { x: 633.5, y: -40 },
      { x: 672.5, y: -40 },
    ],
    // ref blast zone [-150,-260,1110,720] = [left, top, right, bottom] with y down
    blast: { left: -150, right: 1110, top: 260, bottom: -720 },
    // ref view [0,0,960,540] (compact arenas have no view rect: the camera is fixed at the 960x540 canvas)
    view: { minX: 0, maxX: 960, minY: -540, maxY: 0, pad: { x: 0, y: 0 }, minZoom: 1, frame: { above: 70, below: 30 } },
    // ref theme: sky gradient, soil/ledge gradients, top and highlight colours
    theme: {
      backdrop: 'isles',
      refBackdropIndex: null,
      sky: ['#071a22', '#2c8a86'],
      soil: ['#2f7d7a', '#12383a'],
      top: '#37d6a0',
      hi: '#9ffff0',
      ledge: ['#3b9a94', '#1c5555'],
    },
  },
  // ---- Citadel XL ---- ref 🏔 Citadel XL
  citadel: {
    id: 'citadel',
    name: 'Citadel XL',
    glyph: '🏔',
    size: 'xl',
    platforms: [
      // ref [500,900,800,1] ground body
      { id: 'p0', x: 500, y: -1020, w: 800, h: 120, oneWay: true, canDrop: false, main: true },
      // ref [60,760,280,1] ground body
      { id: 'p1', x: 60, y: -880, w: 280, h: 120, oneWay: true, canDrop: false, main: false },
      // ref [1460,760,280,1] ground body
      { id: 'p2', x: 1460, y: -880, w: 280, h: 120, oneWay: true, canDrop: false, main: false },
      // ref [380,700,180]
      { id: 'p3', x: 380, y: -714, w: 180, h: 14, oneWay: true, main: false },
      // ref [1240,700,180]
      { id: 'p4', x: 1240, y: -714, w: 180, h: 14, oneWay: true, main: false },
      // ref [720,640,360]
      { id: 'p5', x: 720, y: -654, w: 360, h: 14, oneWay: true, main: false },
      // ref [200,520,200]
      { id: 'p6', x: 200, y: -534, w: 200, h: 14, oneWay: true, main: false },
      // ref [1400,520,200]
      { id: 'p7', x: 1400, y: -534, w: 200, h: 14, oneWay: true, main: false },
      // ref [520,440,200]
      { id: 'p8', x: 520, y: -454, w: 200, h: 14, oneWay: true, main: false },
      // ref [1080,440,200]
      { id: 'p9', x: 1080, y: -454, w: 200, h: 14, oneWay: true, main: false },
      // ref [780,330,240]
      { id: 'p10', x: 780, y: -344, w: 240, h: 14, oneWay: true, main: false },
      // ref [350,250,180]
      { id: 'p11', x: 350, y: -264, w: 180, h: 14, oneWay: true, main: false },
      // ref [1270,250,180]
      { id: 'p12', x: 1270, y: -264, w: 180, h: 14, oneWay: true, main: false },
      // ref [800,150,200]
      { id: 'p13', x: 800, y: -164, w: 200, h: 14, oneWay: true, main: false },
    ],
    // ref spawn region: x in [620, 1180] at ref y 760 (spawnPt())
    spawns: [
      { x: 655, y: -760 },
      { x: 725, y: -760 },
      { x: 795, y: -760 },
      { x: 865, y: -760 },
      { x: 935, y: -760 },
      { x: 1005, y: -760 },
      { x: 1075, y: -760 },
      { x: 1145, y: -760 },
    ],
    // Yoink! tail spots: resting just above a platform surface, spread from the
    // centre out. Order matters: 1-tail games use the first, 2-tail games the
    // first two, 4-tail games all four.
    yoinkSpawns: [
      { x: 900, y: -628 }, // p5, centre ledge
      { x: 900, y: -138 }, // p13, low centre ledge (risky)
      { x: 200, y: -748 }, // p1, left tower
      { x: 1600, y: -748 }, // p2, right tower
    ],
    // ref blast zone [-250,-350,2050,1350] = [left, top, right, bottom] with y down
    blast: { left: -250, right: 2050, top: 350, bottom: -1350 },
    // ref view [0,0,1800,1100]
    view: { minX: 0, maxX: 1800, minY: -1100, maxY: 0, pad: { x: 200, y: 150 }, minZoom: 0.55, frame: { above: 70, below: 30 } },
    // ref theme: sky gradient, soil/ledge gradients, top and highlight colours
    theme: {
      backdrop: 'citadel',
      refBackdropIndex: 0,
      sky: ['#ff9966', '#ffe8c2'],
      soil: ['#7b6a5a', '#3d342c'],
      top: '#8fbf5a',
      hi: '#d0f09a',
      ledge: ['#a89078', '#6b5844'],
    },
  },
  // ---- Neon City XL ---- ref 🌆 Neon City XL
  neon: {
    id: 'neon',
    name: 'Neon City XL',
    glyph: '🌆',
    size: 'xl',
    platforms: [
      // ref [1000,780,320,1] ground body
      { id: 'p0', x: 1000, y: -900, w: 320, h: 120, oneWay: true, canDrop: false, main: true },
      // ref [100,760,300,1] ground body
      { id: 'p1', x: 100, y: -880, w: 300, h: 120, oneWay: true, canDrop: false, main: false },
      // ref [560,700,260,1] ground body
      { id: 'p2', x: 560, y: -820, w: 260, h: 120, oneWay: true, canDrop: false, main: false },
      // ref [1500,720,300,1] ground body
      { id: 'p3', x: 1500, y: -840, w: 300, h: 120, oneWay: true, canDrop: false, main: false },
      // ref [420,560,140]
      { id: 'p4', x: 420, y: -574, w: 140, h: 14, oneWay: true, main: false },
      // ref [760,500,200]
      { id: 'p5', x: 760, y: -514, w: 200, h: 14, oneWay: true, main: false },
      // ref [1210,540,180]
      { id: 'p6', x: 1210, y: -554, w: 180, h: 14, oneWay: true, main: false },
      // ref [1640,540,140]
      { id: 'p7', x: 1640, y: -554, w: 140, h: 14, oneWay: true, main: false },
      // ref [250,380,180]
      { id: 'p8', x: 250, y: -394, w: 180, h: 14, oneWay: true, main: false },
      // ref [600,330,160]
      { id: 'p9', x: 600, y: -344, w: 160, h: 14, oneWay: true, main: false },
      // ref [980,300,240]
      { id: 'p10', x: 980, y: -314, w: 240, h: 14, oneWay: true, main: false },
      // ref [1380,340,160]
      { id: 'p11', x: 1380, y: -354, w: 160, h: 14, oneWay: true, main: false },
      // ref [1700,380,180]
      { id: 'p12', x: 1700, y: -394, w: 180, h: 14, oneWay: true, main: false },
      // ref [820,150,160]
      { id: 'p13', x: 820, y: -164, w: 160, h: 14, oneWay: true, main: false },
    ],
    // ref spawn region: x in [1040, 1280] at ref y 600 (spawnPt())
    spawns: [
      { x: 1055, y: -600 },
      { x: 1085, y: -600 },
      { x: 1115, y: -600 },
      { x: 1145, y: -600 },
      { x: 1175, y: -600 },
      { x: 1205, y: -600 },
      { x: 1235, y: -600 },
      { x: 1265, y: -600 },
    ],
    // ref blast zone [-250,-350,2250,1250] = [left, top, right, bottom] with y down
    blast: { left: -250, right: 2250, top: 350, bottom: -1250 },
    // ref view [0,0,2000,1000]
    view: { minX: 0, maxX: 2000, minY: -1000, maxY: 0, pad: { x: 200, y: 150 }, minZoom: 0.55, frame: { above: 70, below: 30 } },
    // ref theme: sky gradient, soil/ledge gradients, top and highlight colours
    theme: {
      backdrop: 'neon',
      refBackdropIndex: 1,
      sky: ['#0a0420', '#d6246e'],
      soil: ['#3a2f6b', '#150f33'],
      top: '#00e5ff',
      hi: '#b8fbff',
      ledge: ['#6a4bd1', '#2c1b73'],
    },
  },
  // ---- Crystal Caves XL ---- ref 💎 Crystal Caves XL
  crystal: {
    id: 'crystal',
    name: 'Crystal Caves XL',
    glyph: '💎',
    size: 'xl',
    platforms: [
      // ref [450,1000,800,1] ground body
      { id: 'p0', x: 450, y: -1120, w: 800, h: 120, oneWay: true, canDrop: false, main: true },
      // ref [100,880,260,1] ground body
      { id: 'p1', x: 100, y: -1000, w: 260, h: 120, oneWay: true, canDrop: false, main: false },
      // ref [1340,880,260,1] ground body
      { id: 'p2', x: 1340, y: -1000, w: 260, h: 120, oneWay: true, canDrop: false, main: false },
      // ref [390,790,150]
      { id: 'p3', x: 390, y: -804, w: 150, h: 14, oneWay: true, main: false },
      // ref [775,760,150]
      { id: 'p4', x: 775, y: -774, w: 150, h: 14, oneWay: true, main: false },
      // ref [1160,790,150]
      { id: 'p5', x: 1160, y: -804, w: 150, h: 14, oneWay: true, main: false },
      // ref [150,650,180]
      { id: 'p6', x: 150, y: -664, w: 180, h: 14, oneWay: true, main: false },
      // ref [560,620,160]
      { id: 'p7', x: 560, y: -634, w: 160, h: 14, oneWay: true, main: false },
      // ref [980,620,160]
      { id: 'p8', x: 980, y: -634, w: 160, h: 14, oneWay: true, main: false },
      // ref [1370,650,180]
      { id: 'p9', x: 1370, y: -664, w: 180, h: 14, oneWay: true, main: false },
      // ref [330,500,200]
      { id: 'p10', x: 330, y: -514, w: 200, h: 14, oneWay: true, main: false },
      // ref [750,470,200]
      { id: 'p11', x: 750, y: -484, w: 200, h: 14, oneWay: true, main: false },
      // ref [1170,500,200]
      { id: 'p12', x: 1170, y: -514, w: 200, h: 14, oneWay: true, main: false },
      // ref [100,360,160]
      { id: 'p13', x: 100, y: -374, w: 160, h: 14, oneWay: true, main: false },
      // ref [620,330,140]
      { id: 'p14', x: 620, y: -344, w: 140, h: 14, oneWay: true, main: false },
      // ref [1000,330,140]
      { id: 'p15', x: 1000, y: -344, w: 140, h: 14, oneWay: true, main: false },
      // ref [1440,360,160]
      { id: 'p16', x: 1440, y: -374, w: 160, h: 14, oneWay: true, main: false },
      // ref [700,210,300,1] ground body
      // this body floats over other ledges; one-way like every other platform, as the reference collides it
      { id: 'p17', x: 700, y: -330, w: 300, h: 120, oneWay: true, canDrop: false, main: false },
      // ref [300,200,140]
      { id: 'p18', x: 300, y: -214, w: 140, h: 14, oneWay: true, main: false },
      // ref [1260,200,140]
      { id: 'p19', x: 1260, y: -214, w: 140, h: 14, oneWay: true, main: false },
    ],
    // ref spawn region: x in [550, 1150] at ref y 860 (spawnPt())
    spawns: [
      { x: 587.5, y: -860 },
      { x: 662.5, y: -860 },
      { x: 737.5, y: -860 },
      { x: 812.5, y: -860 },
      { x: 887.5, y: -860 },
      { x: 962.5, y: -860 },
      { x: 1037.5, y: -860 },
      { x: 1112.5, y: -860 },
    ],
    // ref blast zone [-250,-350,1950,1450] = [left, top, right, bottom] with y down
    blast: { left: -250, right: 1950, top: 350, bottom: -1450 },
    // ref view [0,0,1700,1200]
    view: { minX: 0, maxX: 1700, minY: -1200, maxY: 0, pad: { x: 200, y: 150 }, minZoom: 0.55, frame: { above: 70, below: 30 } },
    // ref theme: sky gradient, soil/ledge gradients, top and highlight colours
    theme: {
      backdrop: 'crystal',
      refBackdropIndex: 2,
      sky: ['#1a0a33', '#4b2a8c'],
      soil: ['#5a3fa0', '#24164d'],
      top: '#b36bff',
      hi: '#f0d4ff',
      ledge: ['#7d5ad6', '#3a2480'],
    },
  },
  // ---- Lava Forge XL ---- ref 🌋 Lava Forge XL
  forge: {
    id: 'forge',
    name: 'Lava Forge XL',
    glyph: '🌋',
    size: 'xl',
    platforms: [
      // ref [850,800,500,1] ground body
      { id: 'p0', x: 850, y: -920, w: 500, h: 120, oneWay: true, canDrop: false, main: true },
      // ref [150,860,500,1] ground body
      { id: 'p1', x: 150, y: -980, w: 500, h: 120, oneWay: true, canDrop: false, main: false },
      // ref [1550,860,500,1] ground body
      { id: 'p2', x: 1550, y: -980, w: 500, h: 120, oneWay: true, canDrop: false, main: false },
      // ref [60,680,200]
      { id: 'p3', x: 60, y: -694, w: 200, h: 14, oneWay: true, main: false },
      // ref [1940,680,200]
      { id: 'p4', x: 1940, y: -694, w: 200, h: 14, oneWay: true, main: false },
      // ref [420,640,220]
      { id: 'p5', x: 420, y: -654, w: 220, h: 14, oneWay: true, main: false },
      // ref [1560,640,220]
      { id: 'p6', x: 1560, y: -654, w: 220, h: 14, oneWay: true, main: false },
      // ref [900,620,400]
      { id: 'p7', x: 900, y: -634, w: 400, h: 14, oneWay: true, main: false },
      // ref [250,480,200]
      { id: 'p8', x: 250, y: -494, w: 200, h: 14, oneWay: true, main: false },
      // ref [880,440,440,1] ground body
      // this body floats over other ledges; one-way like every other platform, as the reference collides it
      { id: 'p9', x: 880, y: -560, w: 440, h: 120, oneWay: true, canDrop: false, main: false },
      // ref [1750,480,200]
      { id: 'p10', x: 1750, y: -494, w: 200, h: 14, oneWay: true, main: false },
      // ref [560,330,200]
      { id: 'p11', x: 560, y: -344, w: 200, h: 14, oneWay: true, main: false },
      // ref [1440,330,200]
      { id: 'p12', x: 1440, y: -344, w: 200, h: 14, oneWay: true, main: false },
      // ref [1000,230,200]
      { id: 'p13', x: 1000, y: -244, w: 200, h: 14, oneWay: true, main: false },
    ],
    // ref spawn region: x in [950, 1250] at ref y 700 (spawnPt())
    spawns: [
      { x: 968.75, y: -700 },
      { x: 1006.25, y: -700 },
      { x: 1043.75, y: -700 },
      { x: 1081.25, y: -700 },
      { x: 1118.75, y: -700 },
      { x: 1156.25, y: -700 },
      { x: 1193.75, y: -700 },
      { x: 1231.25, y: -700 },
    ],
    // ref blast zone [-250,-350,2450,1350] = [left, top, right, bottom] with y down
    blast: { left: -250, right: 2450, top: 350, bottom: -1350 },
    // ref view [0,0,2200,1100]
    view: { minX: 0, maxX: 2200, minY: -1100, maxY: 0, pad: { x: 200, y: 150 }, minZoom: 0.5, frame: { above: 70, below: 30 } },
    // ref theme: sky gradient, soil/ledge gradients, top and highlight colours
    theme: {
      backdrop: 'forge',
      refBackdropIndex: 3,
      sky: ['#1a0505', '#8a1f0a'],
      soil: ['#4a3a3a', '#1a1212'],
      top: '#ff7a2e',
      hi: '#ffd07a',
      ledge: ['#6b4a3a', '#2e1c16'],
    },
  },
};
