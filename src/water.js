// water.js — río turquesa cristalino.
// Sombreado estilizado en un solo pase: profundidad por distancia a la orilla, lecho con cáusticas
// (refractadas por las olas), reflexión fresnel del cielo, subsurface scattering hacia el sol,
// destellos especulares, espuma en la orilla y anillos alrededor del barco. Todo configurable.
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, float, vec3, color, mix, smoothstep, sin, exp, pow, abs, normalize, cross, reflect,
  normalLocal, positionViewDirection, normalView, normalViewGeometry, positionView, time,
  mx_noise_float, mx_noise_vec3, mx_worley_noise_vec2, Discard, If, saturate, max, fwidth,
} from 'three/tsl';
import { riverSDFFast as riverSDF, riverFrame, worldRng } from './planet.js';

export const WATER_RADIUS = 0.985;
export const BED_RADIUS = 0.955;

/** Parámetros del agua (uniforms → editables en vivo desde lil-gui). */
export const waterParams = {
  // color y profundidad
  shallow: uniform(color('#22d2e8')),     // junto a la orilla
  deep: uniform(color('#0093c2')),        // centro del río
  depthWidth: uniform(0.07),              // qué tan rápido se vuelve profundo desde la orilla
  bodyGlow: uniform(0.6),                // luz propia del cuerpo de agua (0 = sólo iluminación de la escena)
  clarity: uniform(0.75),                 // cuánto se ve el lecho/cáusticas en la parte profunda
  // cáusticas del lecho
  causticIntensity: uniform(0.8),
  causticScale: uniform(15),
  causticSpeed: uniform(0.25),
  causticSharpness: uniform(0.17),        // ancho de las líneas (menor = más finas)
  causticColor: uniform(color('#9ff8ff')),
  cellShade: uniform(0.22),               // oscurece el interior de las celdas (look de la referencia)
  // olas
  waveStrength: uniform(1),
  waveScale: uniform(15),
  waveSpeed: uniform(1),
  // reflexión
  reflection: uniform(0.35),              // reflejo fresnel del cielo
  reflectionColor: uniform(color('#bfe9ff')),
  fresnelPower: uniform(3.5),
  // refracción
  refraction: uniform(0.012),             // distorsión del lecho por las olas
  // subsurface scattering
  sss: uniform(0.3),
  sssColor: uniform(color('#7dfcff')),
  sssPower: uniform(3),
  sssDistortion: uniform(0.35),
  edgeGlow: uniform(0.1),                // brillo translúcido en las zonas poco profundas
  // destellos del sol
  glint: uniform(1.2),
  glintSharpness: uniform(220),
  // espuma y anillos
  edgeFoam: uniform(0.22),
  foamWidth: uniform(0.012),
  ringAmp: uniform(0.9),
  ringFreq: uniform(160),
  ringSpeed: uniform(3),
  ringDecay: uniform(22),
  ringFoam: uniform(0.4),
  // burbujas
  bubbleOpacity: uniform(0.75),
  // internos
  boatDir: uniform(new THREE.Vector3(0, 0, 1)),
  sunDirView: uniform(new THREE.Vector3(-0.5, 0.8, 0.3).normalize()), // lo actualiza main.js
};
const W = waterParams;

/** Altura de olas (2 ruidos en direcciones distintas) + anillos del barco. vec3(altura, ruidoA, ruidoB). */
const waveField = Fn(([p]) => {
  const t = time.mul(W.waveSpeed);
  const s = W.waveScale;
  const a = mx_noise_float(p.mul(s).add(vec3(t.mul(0.09), t.mul(0.05), t.mul(-0.07))));
  const b = mx_noise_float(p.mul(s.mul(2.07)).add(vec3(t.mul(-0.12), t.mul(0.08), t.mul(0.1))));
  const d = p.sub(W.boatDir).length();
  const rings = sin(d.mul(W.ringFreq).sub(time.mul(W.ringSpeed))).mul(exp(d.mul(W.ringDecay).negate())).mul(smoothstep(0.012, 0.03, d));
  return vec3(a.mul(0.6).add(b.mul(0.3)).mul(W.waveStrength).add(rings.mul(W.ringAmp)), a, b);
});

/** Normal perturbada por derivadas de pantalla (bump de Mikkelsen) — una sola evaluación de ruido. */
const bumpNormal = (height, scale) => {
  const N = normalViewGeometry;
  const dpdx = positionView.dFdx();
  const dpdy = positionView.dFdy();
  const dhdx = height.dFdx().mul(scale);
  const dhdy = height.dFdy().mul(scale);
  const r1 = cross(dpdy, N);
  const r2 = cross(N, dpdx);
  const det = dpdx.dot(r1);
  const grad = det.sign().mul(r1.mul(dhdx).add(r2.mul(dhdy)));
  return normalize(det.abs().mul(N).sub(grad));
};

/** Cáusticas: red de líneas Worley (F2 − F1), dos capas animadas. Devuelve vec2(líneas, celda). */
const causticsAt = Fn(([p]) => {
  const t = time.mul(W.causticSpeed);
  const q1 = p.mul(W.causticScale).add(vec3(0, t, t.mul(0.6)));
  const q2 = p.mul(W.causticScale.mul(1.37)).add(vec3(t.mul(-0.7), 3.1, t.mul(0.4)));
  const w1 = mx_worley_noise_vec2(q1);
  const w2 = mx_worley_noise_vec2(q2);
  const l1 = smoothstep(0.0, W.causticSharpness, w1.y.sub(w1.x)).oneMinus();
  const l2 = smoothstep(0.0, W.causticSharpness, w2.y.sub(w2.x)).oneMinus();
  const lines = l1.mul(0.65).add(l2.mul(0.45)).add(l1.mul(l2).mul(0.8));
  return vec3(lines, w1.x, 0).xy;
});

/** Color "bajo el agua" (cuerpo + lecho con cáusticas), compartido por la superficie y el lecho. */
const underwater = (p, sdf, offset) => {
  const depth = smoothstep(0.0, W.depthWidth, sdf.negate());
  const body = mix(W.shallow, W.deep, depth);
  const c = causticsAt(p.add(offset));
  const visible = mix(float(1), W.clarity, depth);
  const cells = mix(float(1).sub(W.cellShade), float(1), smoothstep(0.0, 0.6, c.y).oneMinus());
  return { depth, color: body.mul(cells).add(W.causticColor.mul(c.x.mul(W.causticIntensity).mul(visible).mul(0.6))) };
};

export function createWater(parent) {
  const group = new THREE.Group();
  group.name = 'water';

  // ---- lecho del río: sólo se dibuja cuando hay transmisión física (> 0) ----
  const bedMat = new THREE.MeshBasicNodeMaterial();
  bedMat.colorNode = Fn(() => {
    const n = normalLocal.normalize();
    return underwater(n, riverSDF(n), vec3(0)).color;
  })();
  const bed = new THREE.Mesh(new THREE.SphereGeometry(BED_RADIUS, 160, 100), bedMat);
  bed.visible = false;

  // ---- superficie del agua ----
  const mat = new THREE.MeshPhysicalNodeMaterial({
    roughness: 0.04,
    metalness: 0,
    transmission: 0,
    thickness: 0.04,
    ior: 1.33,
    specularIntensity: 1,
    envMapIntensity: 0.3,
  });

  const nLocal = normalLocal.normalize();
  const wave = waveField(nLocal);
  const h0 = wave.x;
  mat.normalNode = bumpNormal(h0, float(0.0045));

  const V = positionViewDirection;
  const N = normalView; // normal ya perturbada por normalNode
  const L = W.sunDirView;
  const NdotV = saturate(N.dot(V));

  // refracción falsa: desplaza la lectura del lecho según el campo de olas
  const refractOffset = mx_noise_vec3(nLocal.mul(W.waveScale.mul(0.5)).add(time.mul(W.waveSpeed).mul(0.08))).mul(W.refraction);
  const sdfN = riverSDF(nLocal);
  const uw = underwater(nLocal, sdfN, refractOffset);

  mat.colorNode = Fn(() => {
    // el agua termina justo en la orilla: el pasto se hunde hacia el canal y si no el agua asomaría entre las hebras
    If(sdfN.greaterThan(0.004), () => { Discard(); });
    return uw.color.mul(float(1).sub(W.bodyGlow));
  })();

  mat.emissiveNode = Fn(() => {
    // cuerpo con luz propia
    const body = uw.color.mul(W.bodyGlow);
    // reflexión fresnel del cielo
    const fres = pow(float(1).sub(NdotV), W.fresnelPower);
    const refl = W.reflectionColor.mul(fres.mul(W.reflection));
    // subsurface scattering: luz que atraviesa el agua hacia la cámara + brillo en lo poco profundo
    const H = normalize(L.add(N.mul(W.sssDistortion)));
    const back = pow(saturate(V.dot(H.negate())), W.sssPower);
    const wrap = saturate(N.dot(L).mul(0.5).add(0.5));
    const sss = W.sssColor.mul(back.add(wrap.mul(0.25)).mul(W.sss).mul(float(1).sub(uw.depth.mul(0.5))))
      .add(W.sssColor.mul(float(1).sub(uw.depth).mul(W.edgeGlow)));
    // destellos del sol sobre las olas
    const R = reflect(L.negate(), N);
    const spec = pow(saturate(R.dot(V)), W.glintSharpness).mul(W.glint);
    const crest = smoothstep(0.35, 0.75, wave.y).mul(0.15);
    const glints = vec3(1).mul(spec.mul(crest.add(0.85)));
    // espuma de orilla y de los anillos
    const foamNoise = mx_noise_float(nLocal.mul(32.0).add(time.mul(0.2))).mul(0.5).add(0.5); // frecuencia baja: sin granulado
    const edgeAA = fwidth(sdfN).max(0.0005);
    const edge = smoothstep(0.0, W.foamWidth.add(edgeAA), abs(sdfN.add(0.003))).oneMinus().mul(W.edgeFoam).mul(foamNoise.mul(0.6).add(0.4));
    const d = nLocal.sub(W.boatDir).length();
    const ring = smoothstep(0.75, 1.0, sin(d.mul(W.ringFreq).sub(time.mul(W.ringSpeed))))
      .mul(exp(d.mul(W.ringDecay.mul(1.35)).negate())).mul(smoothstep(0.012, 0.03, d)).mul(W.ringFoam);
    const foam = color('#ffffff').mul(edge.add(ring));
    return body.add(refl).add(sss).add(glints).add(foam);
  })();

  const water = new THREE.Mesh(new THREE.SphereGeometry(WATER_RADIUS, 200, 128), mat);
  water.name = 'water-surface';
  water.receiveShadow = true;

  group.add(bed, water);
  parent.add(group);

  // ---- burbujas ----
  const bubbles = createBubbles(group);

  /** Propiedades físicas del material (transmisión cambia el programa del shader). */
  const setPhysical = ({ roughness, transmission, ior, thickness, envMapIntensity } = {}) => {
    if (roughness !== undefined) mat.roughness = roughness;
    if (ior !== undefined) mat.ior = ior;
    if (thickness !== undefined) mat.thickness = thickness;
    if (envMapIntensity !== undefined) mat.envMapIntensity = envMapIntensity;
    if (transmission !== undefined) {
      const crossed = (mat.transmission > 0) !== (transmission > 0);
      mat.transmission = transmission;
      bed.visible = transmission > 0;
      if (crossed) mat.needsUpdate = true;
    }
  };

  return { group, water, bed, bubbles, material: mat, setPhysical, update: (t) => bubbles.update(t) };
}

function createBubbles(parent, count = 10) {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    transparent: true,
    roughness: 0.0,
    metalness: 0.0,
    depthWrite: false,
    clearcoat: 1,
  });
  const NdotV = saturate(normalView.dot(positionViewDirection));
  const fres = pow(float(1).sub(NdotV), 2.2);
  // highlight especular fijo arriba-izquierda (look de burbuja de jabón)
  const hl = pow(saturate(normalView.dot(vec3(-0.45, 0.6, 0.66).normalize())), 40.0);
  mat.colorNode = color('#e9fdff');
  mat.opacityNode = max(fres.mul(0.8).add(0.1), hl).mul(W.bubbleOpacity);
  mat.emissiveNode = color('#cfffff').mul(fres.mul(0.5)).add(vec3(hl.mul(1.5)));

  const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 24, 16), mat, count);
  mesh.name = 'bubbles';
  const items = [];
  /** Recoloca las burbujas sobre el río actual (al regenerar el mundo). */
  const layout = () => {
    const rand = worldRng(77);
    items.length = 0;
    for (let i = 0; i < count; i++) {
      const t = 0.28 + rand() * 0.36;
      const { pos, tan } = riverFrame(t);
      const side = new THREE.Vector3().crossVectors(pos, tan).normalize();
      const dir = pos.clone().addScaledVector(side, (rand() - 0.5) * 0.12).normalize();
      items.push({ dir, r: 0.009 + rand() * 0.014, phase: rand() * 6.28 });
    }
  };
  layout();
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  const q = new THREE.Quaternion();
  let scale = 1;
  const update = (time) => {
    items.forEach((b, i) => {
      const r = b.r * scale;
      const bob = Math.sin(time * 1.3 + b.phase) * 0.003;
      p.copy(b.dir).multiplyScalar(WATER_RADIUS + r * 0.55 + bob);
      s.set(r, r * 0.8, r);
      q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.dir);
      m.compose(p, q, s);
      mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
  };
  update(0);
  parent.add(mesh);
  return { mesh, update, layout, setScale: (v) => { scale = v; } };
}
