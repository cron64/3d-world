// grass.js — pasto afelpado por "shell texturing" (un solo draw instanciado) + bolas de felpa reutilizables.
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, float, vec3, vec4, color, mix, smoothstep, floor, fract, sin, pow, max,
  normalLocal, positionLocal, instanceIndex, varying, time, mx_noise_float, mx_cell_noise_float,
  cross, normalize, Discard, If, instancedBufferAttribute, int, select, vec2, fwidth, mx_noise_vec3, acos, exp,
} from 'three/tsl';
import { riverField } from './planet.js';
import { furLight } from './lighting.js';

export const MAX_LAYERS = 48;

/** Uniforms compartidos (los controla lil-gui). */
export const grassParams = {
  layers: uniform(32),
  height: uniform(0.07),
  density: uniform(170),
  lod: uniform(1),            // 0 = hebras siempre nítidas (más ruido), 1 = suavizado por distancia/silueta
  wind: uniform(1),
  rootColor: uniform(color('#3f8f1f')),
  tipColor: uniform(color('#a8e43a')),
  furTint: uniform(color('#c4f25a')), // verde más claro para copas/arbustos
};

/** Interacción con el cursor (espacio local del planeta). Los actualiza main.js cada frame. */
export const cursorParams = {
  dir: uniform(new THREE.Vector3(0, 0, 1)), // punto bajo el cursor (dirección unitaria)
  vel: uniform(new THREE.Vector3()),         // velocidad tangente del cursor (para "peinar" el pasto)
  strength: uniform(0),                      // 0..1, entra/sale suavemente
  radius: uniform(0.2),                      // radio de influencia (distancia de cuerda)
  push: uniform(1),                          // intensidad (GUI)
};

/**
 * Deformación por el cursor: aparta las hebras del punto, las aplasta un poco,
 * las arrastra en la dirección del movimiento y añade un temblor elástico que decae.
 */
const cursorOffset = (n, h, scale = float(1)) => {
  const C = cursorParams;
  const toP = n.sub(C.dir);
  const d = toP.length();
  const fall = smoothstep(0.0, C.radius, d).oneMinus().mul(C.strength).mul(C.push);
  // dirección tangente que se aleja del cursor
  const away = normalize(toP.sub(n.mul(toP.dot(n))).add(vec3(1e-5)));
  const bend = h.mul(h);
  const wobble = sin(time.mul(9.0).sub(d.mul(45.0))).mul(0.25).add(1.0);
  const tangentPush = away.mul(fall.mul(bend).mul(0.08).mul(wobble));
  const drag = C.vel.mul(fall.mul(bend).mul(0.6));
  const flatten = n.mul(fall.mul(h).mul(-0.035));
  return tangentPush.add(drag).add(flatten).mul(scale);
};

/**
 * Ondas de viento lanzadas con un clic: un frente que sale del punto y recorre todo el planeta
 * (distancia angular), doblando las hebras hacia fuera. Hasta WAVE_SLOTS ondas simultáneas.
 */
export const WAVE_SLOTS = 4;
export const waveParams = {
  clock: uniform(0),            // reloj propio (segundos), lo avanza main.js
  strength: uniform(1.6),       // fuerza (GUI)
  speed: uniform(1.2),          // radianes/s: ~2.6 s en llegar al otro lado del planeta
  width: uniform(0.22),         // ancho del frente (radianes)
  decay: uniform(0.45),         // cuánto se apaga con el tiempo
  slots: Array.from({ length: WAVE_SLOTS }, () => ({
    dir: uniform(new THREE.Vector3(0, 1, 0)),
    start: uniform(-1000),
  })),
};

/** Campo de las ondas en la dirección n: { off: empuje tangente (vec3), pulse: intensidad 0..~1 }. */
const waveField = (n) => {
  const W = waveParams;
  let off = vec3(0);
  let pulse = float(0);
  for (const s of W.slots) {
    const age = W.clock.sub(s.start);
    const cosA = n.dot(s.dir).clamp(-1, 1);
    const ang = acos(cosA);
    // posición relativa al frente: >0 delante (aún no llega), <0 detrás
    const x = ang.sub(age.mul(W.speed)).div(W.width);
    // el frente empuja hacia fuera y detrás queda un pequeño rebote
    const front = exp(x.mul(x).negate());
    const rebound = exp(x.add(1.6).pow(2).negate()).mul(-0.35);
    const life = exp(age.mul(W.decay).negate()).mul(smoothstep(0.0, 0.08, age));
    const k = front.add(rebound).mul(life).mul(W.strength);
    const away = normalize(n.sub(s.dir.mul(cosA)).add(vec3(1e-4)));
    off = off.add(away.mul(k));
    pulse = pulse.add(front.mul(life).mul(W.strength));
  }
  return { off, pulse };
};

// --- piezas TSL compartidas ---

/**
 * Patrón de hebras con antialiasing: devuelve la COBERTURA (0..1) del fragmento en la altura h.
 * - Borde de cada hebra suavizado con fwidth (no un descarte duro).
 * - LOD: cuando una celda ocupa menos de ~1 píxel (lejos o en ángulo rasante) se mezcla hacia
 *   la cobertura media esperada en esa altura → sin ruido/moiré. Con alphaToCoverage + MSAA
 *   la cobertura se convierte en máscara de muestras (sin ordenar transparencias).
 */
/** Hash barato vec2 → vec4 (aleatorios independientes por celda). */
const hash4 = (c, f) => fract(sin(vec4(
  c.dot(vec2(127.1, 311.7)), c.dot(vec2(269.5, 183.3)), c.dot(vec2(419.2, 371.9)), c.dot(vec2(91.7, 233.1)),
).add(f.mul(17.13))).mul(43758.5453));

const strandCoverage = Fn(([p, h, density, clump, warp]) => {
  const lodBias = grassParams.lod;
  // proyección "cube-sphere": celdas 2D estables sobre la cara dominante del cubo (sin anillos de moiré)
  const a = p.abs();
  const onX = a.x.greaterThanEqual(a.y).and(a.x.greaterThanEqual(a.z));
  const onY = a.y.greaterThanEqual(a.z);
  const uv = select(onX, p.yz.div(a.x), select(onY, p.xz.div(a.y), p.xy.div(a.z)));
  const face = select(onX, p.x.sign().add(1), select(onY, p.y.sign().add(5), p.z.sign().add(9)));
  // warp de baja frecuencia: las filas de la rejilla se ondulan (ya no se ven líneas rectas)
  const q = uv.mul(density.mul(0.82)).add(warp);
  // tamaño de la celda en pantalla (celdas por píxel)
  const footprint = max(fwidth(q.x), fwidth(q.y));
  const aa = footprint.mul(0.5).clamp(0.02, 0.45);
  // cada hebra tiene posición casi libre dentro de su celda (±0.45), grosor, altura e inclinación propios.
  // Como pueden salirse de su celda, se revisan las 4 celdas alrededor del fragmento.
  const lod = smoothstep(0.9, 2.4, footprint).mul(lodBias);
  const base = floor(q.sub(0.5));
  const lean = h.pow(1.5).mul(0.9);
  const sharp = float(0).toVar();
  // lejos / en ángulo rasante (lod≈1) sólo se usa la cobertura media: se salta el detalle
  If(lod.lessThan(0.98), () => {
    for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const c = base.add(vec2(ox, oy));
      const r = hash4(c, face);
      const tilt = vec2(fract(r.w.mul(7.31)), fract(r.w.mul(13.7))).sub(0.5);
      const center = c.add(0.5).add(r.xy.sub(0.5).mul(0.9)).add(tilt.mul(lean));
      const strandH = mix(0.3, 1.0, r.z).mul(mix(0.75, 1.15, clump));
      const thick = mix(0.32, 0.58, fract(r.w.mul(3.17)));
      const radius = thick.mul(float(1.0).sub(h.div(strandH)).max(0.0).pow(0.7));
      const d = q.sub(center).length();
      const s = smoothstep(radius.sub(aa), radius.add(aa), d).oneMinus().mul(select(radius.greaterThan(0.0), float(1), float(0)));
      sharp.assign(max(sharp, s));
    }
  });
  // cobertura media esperada a esta altura (todas las hebras promediadas)
  // con variación por mechones (celdas 5× más grandes) para no perder textura al promediar
  const tuft = mx_cell_noise_float(vec3(floor(q.div(5.0)), face.mul(91.0)));
  const expected = pow(float(1).sub(h.div(mix(0.7, 1.1, tuft))).max(0.0), 1.6).mul(mix(0.8, 1.1, clump));
  return mix(sharp, expected, lod);
});

/** Desplazamiento de viento: empuja las puntas en una tangente con sin(time + ruido). */
const windOffset = (n, h, amount) => {
  const tangent = normalize(cross(n, vec3(0.31, 1.0, 0.17)));
  const phase = sin(n.x.mul(7.0).add(n.y.mul(5.3)).add(n.z.mul(6.1))).mul(3.0).add(n.x.mul(11.0));
  const sway = sin(time.mul(1.7).add(phase)).add(sin(time.mul(3.1).add(phase.mul(1.7))).mul(0.35));
  return tangent.mul(sway.mul(h.mul(h)).mul(amount));
};

// ---------- Pasto del planeta ----------

function makeGrassMaterial({ base = false } = {}) {
  const mat = new THREE.MeshLambertNodeMaterial(); // difuso: la felpa no necesita especular (y es más barato por capa)
  mat.alphaToCoverage = true; // cobertura (hebras + orilla) → máscara MSAA: bordes suaves sin ordenar transparencias
  const P = grassParams;

  // altura normalizada de la capa: 0 en la base, (1/N .. 1) en las shells
  const hVertex = base ? float(0) : float(instanceIndex).add(1).div(P.layers);

  mat.positionNode = Fn(() => {
    const n = normalLocal;
    const sdf = riverField(n).x;
    // las orillas "caen" hacia dentro del canal
    const slump = smoothstep(0.0, 0.07, sdf).oneMinus().mul(0.024);
    const r = float(1).add(hVertex.mul(P.height)).sub(slump.mul(float(1).sub(hVertex.mul(0.4))));
    const p = n.mul(r);
    if (base) return p;
    const wv = waveField(n);
    const gust = wv.off.mul(hVertex.mul(hVertex).mul(0.11)).add(n.mul(wv.pulse.mul(hVertex).mul(-0.034)));
    return p.add(windOffset(n, hVertex, P.wind.mul(0.012))).add(cursorOffset(n, hVertex)).add(gust);
  })();
  // brillo de la onda (las hebras dobladas muestran su cara clara): calculado por vértice
  const gustGlow = base ? float(0) : varying(waveField(normalLocal).pulse.mul(hVertex));

  const h = varying(hVertex);
  // ondulación de la rejilla (en unidades de celda), calculada por vértice: es de baja frecuencia
  const warpV = varying(mx_noise_vec3(normalLocal.mul(6.0)).xy.mul(2.2).add(mx_noise_vec3(normalLocal.mul(17.0).add(3.1)).xy.mul(0.8)));

  // nodos compartidos por color y emisión
  const nF = normalLocal.normalize();
  const fieldF = riverField(nF);
  const hueVar = fieldF.z;
  const tip = mix(P.tipColor, P.tipColor.mul(vec3(1.12, 1.04, 0.55)), hueVar.mul(0.55));
  const root = mix(P.rootColor, P.rootColor.mul(vec3(0.8, 1.05, 0.9)), hueVar);
  const albedo = mix(root, tip, pow(h, 0.8));
  // AO por altura de shell (raíces oscuras) + orilla
  const ao = mix(0.32, 1.0, pow(h, 0.7)).mul(smoothstep(-0.01, 0.06, fieldF.x).mul(0.25).add(0.75));
  const shaded = albedo.mul(ao);

  mat.colorNode = Fn(() => {
    const n = nF;
    const field = fieldF;
    const sdf = field.x;
    // capas altas se retiran del río => hombro de orilla redondeado.
    // Corte SUAVE (no Discard duro): con fwidth + alphaToCoverage el borde de cada capa queda
    // antialiaseado; además las hebras se van raleando en una franja junto al agua.
    const edgeT = h.mul(0.028);
    const aaE = fwidth(sdf).mul(1.5).max(0.0004);
    const bank = smoothstep(edgeT.sub(aaE), edgeT.add(aaE).add(base ? 0.0 : 0.008), sdf);
    const strands = base ? float(1) : strandCoverage(n, h, P.density, field.y, warpV);
    const cov = strands.mul(bank);
    If(cov.lessThan(0.02), () => { Discard(); });
    return vec4(shaded, cov);
  })();
  // wrap lighting + translucidez lima en las puntas
  mat.emissiveNode = furLight(shaded, h).add(P.tipColor.mul(gustGlow.mul(0.55)));

  return mat;
}

export function createGrass(parent) {
  const geo = new THREE.SphereGeometry(1, 192, 128);

  const base = new THREE.Mesh(geo, makeGrassMaterial({ base: true }));
  base.castShadow = false; // el Discard del río no aplica al pase de sombras: taparía el agua
  base.receiveShadow = true;
  base.name = 'grass-base';

  const shells = new THREE.InstancedMesh(geo, makeGrassMaterial(), MAX_LAYERS);
  shells.count = grassParams.layers.value;
  shells.receiveShadow = true;
  shells.frustumCulled = false;
  shells.name = 'grass-shells';

  parent.add(base, shells);
  return {
    base,
    shells,
    setLayers(n) {
      n = Math.max(4, Math.min(MAX_LAYERS, Math.round(n)));
      grassParams.layers.value = n;
      shells.count = n;
    },
  };
}

// ---------- Bolas de felpa (copa del árbol, arbustos) ----------

/**
 * Crea un grupo de esferas con el mismo shader de felpa.
 * blobs: [{ position: Vector3, radius: number, tint?: Color }]
 */
export function createFurBlobs(blobs, { layers = 14, heightRel = 0.2, worldDensity = 230, tint = grassParams.furTint, name = 'fur', interactive = false } = {}) {
  const group = new THREE.Group();
  group.name = name;
  const count = blobs.length;

  // núcleo sólido (proyecta sombras)
  const coreGeo = new THREE.SphereGeometry(1, 28, 18);
  const coreMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.95 });
  const core = new THREE.InstancedMesh(coreGeo, coreMat, count);
  core.castShadow = true;
  core.receiveShadow = true;

  // datos por blob: tinte rgb + radio
  const data = new Float32Array(count * layers * 4);
  const coreData = new Float32Array(count * 4);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const shells = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 28, 18), null, count * layers);

  blobs.forEach((b, i) => {
    s.setScalar(b.radius);
    q.setFromEuler(new THREE.Euler(Math.random() * 6, Math.random() * 6, Math.random() * 6));
    m.compose(b.position, q, s);
    core.setMatrixAt(i, m);
    const t = b.tint ?? new THREE.Color(1, 1, 1);
    coreData.set([t.r, t.g, t.b, b.radius], i * 4);
    for (let l = 0; l < layers; l++) {
      shells.setMatrixAt(i * layers + l, m);
      data.set([t.r, t.g, t.b, b.radius], (i * layers + l) * 4);
    }
  });

  const shellAttr = new THREE.InstancedBufferAttribute(data, 4);
  const coreAttr = new THREE.InstancedBufferAttribute(coreData, 4);

  const rootC = grassParams.rootColor;
  coreMat.colorNode = Fn(() => {
    const d = varying(instancedBufferAttribute(coreAttr));
    return mix(rootC, tint, 0.15).mul(d.xyz).mul(0.55);
  })();

  const mat = new THREE.MeshLambertNodeMaterial();
  const L = int(layers);
  const hV = float(instanceIndex.mod(L)).add(1).div(float(layers));
  const blobData = instancedBufferAttribute(shellAttr);

  // Nota: la instanciación ya se aplicó a positionLocal/normalLocal antes de positionNode,
  // así que desplazamos en el espacio del grupo, escalando por el radio de cada blob.
  mat.positionNode = Fn(() => {
    const n = normalLocal.normalize();
    const radius = blobData.w;
    const p = positionLocal.add(n.mul(hV.mul(heightRel).mul(radius)));
    const out = p.add(windOffset(n, hV, grassParams.wind.mul(0.05).mul(radius)));
    // los arbustos viven en el espacio local del planeta: reaccionan al cursor (se sacuden un poco)
    if (!interactive) return out;
    const dirL = normalize(positionLocal);
    const wv = waveField(dirL);
    return out.add(cursorOffset(dirL, hV, float(0.6))).add(wv.off.mul(hV.mul(0.03)));
  })();

  const h = varying(hV);
  const vData = varying(blobData);
  mat.colorNode = Fn(() => {
    const n = normalLocal.normalize();
    const density = max(vData.w.mul(worldDensity), 8.0);
    const cov = strandCoverage(n, h, density, fract(vData.w.mul(173.0)).mul(0.5).add(0.25), vec2(0));
    If(cov.lessThan(0.02), () => { Discard(); });
    const hueVar = n.y.mul(0.5).add(0.5);
    const tipC = mix(tint, tint.mul(vec3(1.1, 1.05, 0.6)), hueVar.mul(0.5)).mul(vData.xyz);
    const c = mix(rootC.mul(vData.xyz), tipC, pow(h, 0.7));
    return vec4(c.mul(mix(0.38, 1.0, h)), cov);
  })();
  {
    const tipC = mix(tint, tint.mul(vec3(1.1, 1.05, 0.6)), normalLocal.normalize().y.mul(0.25).add(0.25)).mul(vData.xyz);
    const c = mix(rootC.mul(vData.xyz), tipC, pow(h, 0.7)).mul(mix(0.38, 1.0, h));
    mat.emissiveNode = furLight(c, h).mul(0.8);
  }
  mat.alphaToCoverage = true;

  shells.material = mat;
  shells.receiveShadow = true;
  shells.frustumCulled = false;
  core.frustumCulled = false;

  group.add(core, shells);
  return group;
}
