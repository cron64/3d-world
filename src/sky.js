// sky.js — degradado de cielo (backgroundNode) y nubes de esferas suaves con parallax.
import * as THREE from 'three/webgpu';
import {
  color, mix, smoothstep, positionWorldDirection, uniform, float, pow, saturate,
  normalView, positionViewDirection, normalWorld, positionLocal, normalLocal, varying, vec3, time,
  mx_worley_noise_float,
} from 'three/tsl';
import { rng } from './planet.js';

export const skyParams = {
  top: uniform(color('#0f84e6')),
  bottom: uniform(color('#5cbcff')),
};

export function setupSky(scene) {
  const y = positionWorldDirection.y;
  scene.backgroundNode = mix(skyParams.bottom, skyParams.top, smoothstep(-0.25, 0.65, y));
}

/**
 * Escena de entorno (para PMREM): mismo cielo azul + horizonte claro + "suelo" verde y un sol suave.
 * Da reflejos azules al agua en vez del gris de un RoomEnvironment.
 */
export function createEnvScene() {
  const env = new THREE.Scene();
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide });
  const d = positionWorldDirection;
  // degradado azul (arriba) → cian claro (horizonte) → verde (abajo): GI falso high-key
  const sky = mix(color('#d4f3ff'), color('#5fbcf5'), smoothstep(0.0, 0.6, d.y));
  const ground = mix(color('#c4ecd8'), color('#86c95a'), smoothstep(0.0, 0.35, d.y.negate()));
  const sunDir = new THREE.Vector3(-0.55, 0.75, 0.35).normalize();
  const sun = pow(saturate(d.dot(sunDir)), 64.0).mul(3.0);
  mat.colorNode = mix(ground, sky, smoothstep(-0.05, 0.02, d.y)).add(sun);
  env.add(new THREE.Mesh(new THREE.SphereGeometry(10, 64, 32), mat));
  return env;
}

/** Parámetros de las nubes (uniforms → se pueden cambiar en vivo desde lil-gui). */
export const cloudParams = {
  opacity: uniform(0.92),        // opacidad global
  softness: uniform(0.55),       // ancho del desvanecido en los bordes (0 = borde duro)
  puff: uniform(0.35),           // cuánto "abultan" las bolitas (desplazamiento por ruido fbm)
  puffScale: uniform(1.6),       // frecuencia del ruido (más alto = bolitas más pequeñas)
  edgeNoise: uniform(0.25),      // erosión ruidosa del borde (bordes deshilachados)
  shade: uniform(0.35),          // contraste de luz/sombra entre bolitas
  evolve: uniform(0.03),         // velocidad con la que el ruido cambia en el tiempo
  lightColor: uniform(color('#ffffff')),
  shadowColor: uniform(color('#b9d3ee')),
  drift: 0.004,                  // velocidad de giro del anillo de nubes (rad/s)
};

export function createClouds(scene, count = 14) {
  const rand = rng(404);
  const spheres = [];
  for (let g = 0; g < count; g++) {
    const a = rand() * Math.PI * 2;
    const r = 11 + rand() * 6;
    // más densas abajo
    const low = rand() < 0.7;
    const cy = low ? -1.5 - rand() * 4.5 : 0.5 + rand() * 3.5;
    const center = new THREE.Vector3(Math.cos(a) * r, cy, Math.sin(a) * r);
    const size = 0.9 + rand() * 1.4;
    const n = 5 + Math.floor(rand() * 6);
    // eje horizontal tangente al anillo
    const tangent = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a));
    for (let i = 0; i < n; i++) {
      const u = (i / (n - 1) - 0.5) * 2;
      const rad = size * (0.55 + (1 - Math.abs(u)) * 0.6 + rand() * 0.25);
      const p = center.clone()
        .addScaledVector(tangent, u * size * 1.9 + (rand() - 0.5) * 0.4)
        .add(new THREE.Vector3(0, (1 - Math.abs(u)) * size * 0.35 + rand() * 0.2, 0));
      spheres.push({ p, rad, center });
    }
  }

  const C = cloudParams;
  // sin iluminación de la escena: sombreado propio (más barato y sin tinte verde del entorno)
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });

  // ruido Worley invertido (1 - F1) = cúpulas redondas → bolitas tipo coliflor; 2 octavas
  const t = vec3(0, time.mul(C.evolve), time.mul(C.evolve).mul(0.7));
  const noiseAt = (p) => {
    const q = p.mul(C.puffScale).add(t);
    const big = float(1).sub(mx_worley_noise_float(q));
    const small = float(1).sub(mx_worley_noise_float(q.mul(2.3).add(7.1)));
    return big.mul(0.72).add(small.mul(0.28)).clamp(0, 1);
  };
  const nVert = noiseAt(positionLocal);
  // la instanciación ya se aplicó: desplazamos a lo largo de la normal
  mat.positionNode = positionLocal.add(normalLocal.normalize().mul(nVert.sub(0.45).mul(C.puff)));
  const vN = varying(nVert);

  const facing = saturate(normalView.dot(positionViewDirection));
  const lightDir = vec3(-0.45, 0.8, 0.35).normalize();
  const lit = smoothstep(-0.55, 0.75, normalWorld.dot(lightDir).mul(0.8).add(vN.sub(0.5).mul(C.shade.mul(2.5))));
  const ao = mix(float(1).sub(C.shade.mul(0.35)), float(1), vN);
  mat.colorNode = mix(C.shadowColor, C.lightColor, lit).mul(ao).mul(mix(0.94, 1.0, facing));
  const edge = facing.add(vN.sub(0.5).mul(C.edgeNoise.mul(1.6)));
  mat.opacityNode = smoothstep(0.0, C.softness.max(0.001), edge).mul(C.opacity);

  const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 48, 32), mat, spheres.length);
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  /** Recoloca las bolitas: `size` escala cada nube respecto a su centro, `flatten` aplana la base. */
  const layout = (size = 1, flatten = 0.72) => {
    spheres.forEach((s, i) => {
      pos.copy(s.p).sub(s.center).multiplyScalar(size).add(s.center);
      scl.set(s.rad * size, s.rad * size * flatten, s.rad * size);
      m.compose(pos, q, scl);
      mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
  };
  layout();

  const group = new THREE.Group();
  group.name = 'clouds';
  group.add(mesh);
  scene.add(group);
  return { group, mesh, layout, update: (dt) => { group.rotation.y += dt * C.drift; } };
}
