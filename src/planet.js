// planet.js — sistema de coordenadas del planeta, máscara del río (TSL + JS) y núcleo.
import * as THREE from 'three/webgpu';
import { Fn, vec3, vec4, float, min, smoothstep, mx_noise_float, normalize, uv, texture, atan, asin, sin, cos, PI } from 'three/tsl';

export const PLANET_RADIUS = 1;

// ---------- utilidades ----------
const DEG = Math.PI / 180;

/** Dirección unitaria desde longitud/latitud (grados). lon 0 = +Z (frente), lon + = derecha (+X). */
export function dirFromLonLat(lon, lat) {
  const la = lat * DEG, lo = lon * DEG;
  return new THREE.Vector3(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo));
}

/** PRNG determinista (mulberry32). */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Dirección uniforme aleatoria en la esfera. */
export function randomDir(rand) {
  const u = rand() * 2 - 1, th = rand() * Math.PI * 2, s = Math.sqrt(1 - u * u);
  return new THREE.Vector3(s * Math.cos(th), u, s * Math.sin(th));
}

const _up = new THREE.Vector3(0, 1, 0);
const _qTwist = new THREE.Quaternion();
/** Cuaternión que alinea +Y con `dir`, con giro opcional alrededor de la normal. */
export function surfaceQuat(dir, twist = 0, out = new THREE.Quaternion()) {
  out.setFromUnitVectors(_up, dir);
  _qTwist.setFromAxisAngle(_up, twist);
  return out.multiply(_qTwist);
}

// ---------- mundo (semilla) ----------
// La semilla 0 es el mundo "de fábrica" (diseñado a mano). Cualquier otra genera uno nuevo
// de forma determinista: río, estanques, árbol, rocas y brotes. El resto (arbustos, flores,
// burbujas) usa worldRng(), que también depende de la semilla.
export const DEFAULT_SEED = 0;
export const world = {
  seed: DEFAULT_SEED,
  treeDir: new THREE.Vector3(),
  rockSpots: [],   // [{ dir, s: [x, y, z] }]  (el índice 3 es la roca "de arriba" rodeada de arbustos)
  sproutSpots: [], // [Vector3]
};

/** PRNG para un subsistema (salt). Con la semilla por defecto reproduce exactamente el mundo original. */
export function worldRng(salt) {
  if (world.seed === DEFAULT_SEED) return rng(salt);
  return rng((Math.imul(world.seed ^ 0x9e3779b9, 2654435761) ^ Math.imul(salt, 7919)) >>> 0);
}

// ---------- definición del río ----------
// Valores de fábrica: curva en "S" (lon/lat en el espacio local del planeta).
const DEFAULT_RIVER_CONTROL = [
  [165, 38], [128, 42], [96, 38], [74, 31], [55, 20], [33, 10], [12, 4],
  [-6, -5], [-17, -18], [-22, -36], [-38, -58], [-105, -62], [-160, -40],
];
// Estanques: [lon, lat, radio]. Los primeros están arriba; los dos últimos rematan los extremos del río.
const DEFAULT_PONDS = [
  [-30, 56, 0.1],
  [38, 57, 0.095],
  [-82, 34, 0.085],
  [125, 70, 0.1],
  [-150, 52, 0.09],
  [16, 30, 0.042], // el "ojo" pequeño en medio del prado
];
const DEFAULT_TREE = [-62, 70];
const DEFAULT_ROCKS = [
  [98, 12, [0.075, 0.06, 0.065]],
  [80, -22, [0.07, 0.06, 0.06]],
  [-88, -8, [0.08, 0.06, 0.07]],
  [6, 66, [0.07, 0.045, 0.06]],
  [-150, -5, [0.06, 0.05, 0.055]],
];
const DEFAULT_SPROUTS = [[8, 78], [22, 72], [-100, 8], [-95, -12], [150, 10], [70, 45], [-160, 35], [-60, -40]];

// Ancho (distancia de cuerda) a lo largo del río (t ∈ [0,1]).
let riverWidthParams = { base: 0.105, bulge: 0.04, ripple: 0.012, freq: 17 };
const RIVER_WIDTH = (t) => {
  const w = riverWidthParams;
  return w.base + w.bulge * Math.sin(t * Math.PI) + w.ripple * Math.sin(t * w.freq);
};

export let riverCurve = null;
// Polilínea densa (JS: barco, colocación) y polilínea gruesa (TSL: máscara). Se mutan en sitio.
export const riverDense = [];
const SHADER_SEGMENTS = 26;
const riverCoarse = [];
export const PONDS = [];

function setRiver(control) {
  riverCurve = new THREE.CatmullRomCurve3(control.map(([lo, la]) => dirFromLonLat(lo, la)), false, 'centripetal');
  riverDense.length = 0;
  riverDense.push(...riverCurve.getSpacedPoints(256).map((p) => p.normalize()));
  riverCoarse.length = 0;
  riverCoarse.push(...riverCurve.getSpacedPoints(SHADER_SEGMENTS).map((p) => p.normalize()));
}

/** Genera (o restaura) el mundo para una semilla. Después hay que volver a hornear con bakeRiverField(). */
export function generateWorld(seed = DEFAULT_SEED) {
  world.seed = Math.max(0, Math.floor(Number(seed) || 0));
  PONDS.length = 0;
  world.rockSpots.length = 0;
  world.sproutSpots.length = 0;

  if (world.seed === DEFAULT_SEED) {
    riverWidthParams = { base: 0.105, bulge: 0.04, ripple: 0.012, freq: 17 };
    setRiver(DEFAULT_RIVER_CONTROL);
    DEFAULT_PONDS.forEach(([lo, la, r]) => PONDS.push({ c: dirFromLonLat(lo, la), r }));
    world.treeDir.copy(dirFromLonLat(...DEFAULT_TREE));
    DEFAULT_ROCKS.forEach(([lo, la, s]) => world.rockSpots.push({ dir: dirFromLonLat(lo, la), s: [...s] }));
    DEFAULT_SPROUTS.forEach(([lo, la]) => world.sproutSpots.push(dirFromLonLat(lo, la)));
    buildRiverNodes();
    return world;
  }

  const R = worldRng(1);
  const between = (a, b) => a + R() * (b - a);

  // --- río: serpentea ~300° de longitud; su tramo medio queda de frente a la cámara inicial ---
  const step = between(21, 30);
  const lon0 = 10 + 6 * step + between(-35, 35);
  const latC = between(-10, 15), amp = between(18, 42), freq = between(0.35, 0.75), ph = between(0, Math.PI * 2);
  const tilt = between(-50, 50);
  const control = [];
  for (let i = 0; i < 13; i++) {
    const lat = latC + amp * Math.sin(i * freq + ph) + tilt * (i / 12 - 0.5) + between(-4, 4);
    control.push([lon0 - i * step + between(-4, 4), Math.max(-72, Math.min(72, lat))]);
  }
  riverWidthParams = { base: between(0.085, 0.125), bulge: between(0.01, 0.05), ripple: between(0.005, 0.02), freq: between(8, 22) };
  setRiver(control);

  // --- estanques (prefieren el hemisferio superior), separados del río y entre sí ---
  const pondCount = 3 + Math.floor(R() * 4);
  for (let tries = 0; PONDS.length < pondCount && tries < 400; tries++) {
    const d = randomDir(R);
    if (d.y < -0.2 && R() < 0.7) continue;
    const r = between(0.05, 0.11);
    if (riverSDFJS(d) > r + 0.09) PONDS.push({ c: d, r });
  }

  // --- árbol: arriba, lejos del agua ---
  let best = null, bestScore = -Infinity;
  for (let i = 0; i < 300; i++) {
    const d = randomDir(R);
    const score = riverSDFJS(d) * 2 + d.y + R() * 0.3;
    if (d.y > 0.6 && score > bestScore) { best = d; bestScore = score; }
  }
  world.treeDir.copy(best ?? new THREE.Vector3(0, 1, 0));

  // --- rocas: 4 repartidas + 1 "arriba" (índice 3) ---
  const rockOk = (d) => riverSDFJS(d) > 0.07 && d.distanceTo(world.treeDir) > 0.3
    && world.rockSpots.every((r) => r.dir.distanceTo(d) > 0.35);
  const rockScale = () => { const k = between(0.8, 1.2); return [0.072 * k, between(0.045, 0.06) * k, 0.064 * k]; };
  for (let i = 0; i < 300 && world.rockSpots.length < 5; i++) {
    const wantTop = world.rockSpots.length === 3;
    const d = randomDir(R);
    if (wantTop && d.y < 0.55) continue;
    if (!wantTop && Math.abs(d.y) > 0.6) continue;
    if (rockOk(d)) world.rockSpots.push({ dir: d, s: rockScale() });
  }

  // --- brotes ---
  for (let i = 0; i < 300 && world.sproutSpots.length < 8; i++) {
    const d = randomDir(R);
    if (riverSDFJS(d) > 0.06 && d.distanceTo(world.treeDir) > 0.2) world.sproutSpots.push(d);
  }

  buildRiverNodes();
  return world;
}

// ---------- máscara del río en TSL ----------
/**
 * Distancia con signo al agua (negativa dentro del río/estanques) para una dirección local unitaria.
 * Incluye ruido simplex de baja frecuencia para bordes orgánicos.
 * Se reconstruye con cada mundo (los puntos del río son constantes dentro del shader).
 */
export let riverSDF = null;
/** 1 = agua, 0 = pasto, bordes suaves. */
export let riverMask = null;

function buildRiverNodes() {
  const coarse = riverCoarse.map((p) => p.clone());
  const ponds = PONDS.map(({ c, r }) => ({ c: c.clone(), r }));
  const widths = coarse.slice(0, -1).map((_, i) => RIVER_WIDTH((i + 0.5) / SHADER_SEGMENTS));
  riverSDF = Fn(([nIn]) => {
    const p = normalize(nIn);
    let sdf = float(10.0);
    for (let i = 0; i < SHADER_SEGMENTS; i++) {
      const a = coarse[i], b = coarse[i + 1];
      const ab = b.clone().sub(a);
      const inv = 1 / ab.lengthSq();
      const A = vec3(a.x, a.y, a.z), AB = vec3(ab.x, ab.y, ab.z);
      const t = p.sub(A).dot(AB).mul(inv).clamp(0, 1);
      const d = p.sub(A.add(AB.mul(t))).length().sub(widths[i]);
      sdf = min(sdf, d);
    }
    for (const { c, r } of ponds) {
      sdf = min(sdf, p.sub(vec3(c.x, c.y, c.z)).length().sub(r));
    }
    const n1 = mx_noise_float(p.mul(3.1)).mul(0.028);
    const n2 = mx_noise_float(p.mul(9.7).add(7.3)).mul(0.009);
    return sdf.add(n1).add(n2);
  }).setLayout({ name: 'riverSDF', type: 'float', inputs: [{ name: 'n', type: 'vec3' }] });
  riverMask = Fn(([n]) => smoothstep(-0.012, 0.012, riverSDF(n)).oneMinus())
    .setLayout({ name: 'riverMask', type: 'float', inputs: [{ name: 'n', type: 'vec3' }] });
}

// ---------- horneado: el campo se calcula UNA vez en una textura equirectangular ----------
// R = riverSDF (con ruido), G = ruido de mechones (felpa), B = ruido de tono, A = 1.
// Las shells del pasto leen esta textura en vez de evaluar 26 segmentos + ruido por capa y fragmento.
const BAKE_W = 2048, BAKE_H = 1024;
export const riverFieldTarget = new THREE.RenderTarget(BAKE_W, BAKE_H, {
  type: THREE.HalfFloatType,
  format: THREE.RGBAFormat,
  generateMipmaps: false,
  depthBuffer: false,
});
riverFieldTarget.texture.wrapS = THREE.RepeatWrapping;
riverFieldTarget.texture.wrapT = THREE.ClampToEdgeWrapping;
riverFieldTarget.texture.minFilter = THREE.LinearFilter;
riverFieldTarget.texture.magFilter = THREE.LinearFilter;

/** uv equirectangular de una dirección unitaria (inversa de la usada en el horneado). */
const dirToUV = (n) => vec3(atan(n.x, n.z).div(PI.mul(2)).add(0.5), asin(n.y.clamp(-1, 1)).div(PI).add(0.5), 0).xy;

export async function bakeRiverField(renderer) {
  const mat = new THREE.MeshBasicNodeMaterial();
  mat.colorNode = Fn(() => {
    const u = uv();
    const lon = u.x.sub(0.5).mul(PI.mul(2));
    const lat = u.y.sub(0.5).mul(PI);
    const n = vec3(cos(lat).mul(sin(lon)), sin(lat), cos(lat).mul(cos(lon)));
    const clump = mx_noise_float(n.mul(9.0)).mul(0.5).add(0.5);
    const hue = mx_noise_float(n.mul(4.0)).mul(0.5).add(0.5);
    // la salida del material se satura a [0,1]: guardamos el SDF con offset +0.5 (rango útil −0.5..0.5)
    return vec4(riverSDF(n).add(0.5), clump, hue, 1);
  })();
  const quad = new THREE.QuadMesh(mat);
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(riverFieldTarget);
  quad.render(renderer);
  renderer.setRenderTarget(prev);
  mat.dispose();
}

/** Lectura rápida del campo horneado: vec4(sdf, clump, hue, 1). */
export const riverField = (n) => {
  const t = texture(riverFieldTarget.texture, dirToUV(normalize(n)));
  return vec4(t.x.sub(0.5), t.y, t.z, t.w);
};
/** Versiones rápidas (horneadas) de la máscara. */
export const riverSDFFast = (n) => riverField(n).x;
export const riverMaskFast = (n) => smoothstep(-0.012, 0.012, riverSDFFast(n)).oneMinus();

// ---------- versión JS (sin ruido) para colocar objetos ----------
const _tmp = new THREE.Vector3();
export function riverSDFJS(dir) {
  const p = _tmp.copy(dir).normalize();
  let sdf = 10;
  for (let i = 0; i < riverDense.length - 1; i++) {
    const a = riverDense[i], b = riverDense[i + 1];
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const l2 = abx * abx + aby * aby + abz * abz;
    let t = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / l2;
    t = Math.max(0, Math.min(1, t));
    const dx = p.x - (a.x + abx * t), dy = p.y - (a.y + aby * t), dz = p.z - (a.z + abz * t);
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - RIVER_WIDTH(i / (riverDense.length - 1));
    if (d < sdf) sdf = d;
  }
  for (const { c, r } of PONDS) sdf = Math.min(sdf, p.distanceTo(c) - r);
  return sdf;
}

/** Punto + tangente del río en el parámetro t∈[0,1]. */
export function riverFrame(t) {
  const pos = riverCurve.getPointAt(t).normalize();
  const tan = riverCurve.getTangentAt(t);
  tan.sub(pos.clone().multiplyScalar(tan.dot(pos))).normalize();
  return { pos, tan };
}

// ---------- planeta ----------
export function createPlanet() {
  const group = new THREE.Group();
  group.name = 'planet';
  // Inclinación ~15° en X y Z para ver la cara superior y el río por delante.
  group.rotation.set(15 * DEG, 0, 9 * DEG);
  return group;
}

// mundo inicial (semilla por defecto)
generateWorld(DEFAULT_SEED);
