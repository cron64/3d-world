// lighting.js — look "Pixar de día soleado": high-key, bajo contraste, sombras con tinte verde-azul.
// Parámetros compartidos (uniforms) + helpers de sombreado reutilizados por el pasto y la felpa.
import * as THREE from 'three/webgpu';
import { Fn, uniform, color, vec3, saturate, pow, normalView, positionViewDirection } from 'three/tsl';

/** Valores de la iluminación (los aplica main.js; los uniforms se editan en vivo desde lil-gui). */
export const LIGHT_DEFAULTS = {
  sunColor: '#fff1d6', sunIntensity: 2.6, shadowRadius: 8,
  hemiSky: '#a8dcff', hemiGround: '#7cc43a', hemiIntensity: 1.1,
  fillColor: '#bfe9ff', fillIntensity: 0.7,
  rimColor: '#d8f3ff', rimIntensity: 1.4,
  envIntensity: 0.7,
  exposure: 1.15,
  bloomStrength: 0.2, bloomThreshold: 0.9,
  saturation: 1.1,
};

export const lightParams = {
  // tinte de la luz del sol dentro de la sombra (nunca gris/negro)
  shadowTint: uniform(color('#6fb3b0')),
  // GTAO: intensidad y color hacia el que oscurece la oclusión
  aoIntensity: uniform(0.8),
  aoTint: uniform(color('#4f8f88')),
  // pasto
  wrap: uniform(0.5),                     // wrap lighting (luz que "envuelve" el terminador)
  translucency: uniform(0.35),            // luz que atraviesa las puntas
  translucencyColor: uniform(color('#c8ff5a')),
  // internos (los actualiza main.js cada frame)
  sunDirView: uniform(new THREE.Vector3(-0.5, 0.8, 0.3).normalize()),
  sunRadiance: uniform(new THREE.Vector3(2.6, 2.48, 2.2)), // color del sol × intensidad
};
const P = lightParams;

/** Sombra recibida → mezcla con el tinte en vez de ir a negro. */
const tintedShadow = Fn(([shadow]) => shadow.mix(P.shadowTint, vec3(1)));

/** Aplica sombras tintadas a todos los materiales de nodos bajo `root`. */
export function tintShadows(root) {
  root.traverse((o) => {
    if (!o.isMesh || !o.receiveShadow) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m?.isNodeMaterial || m.receivedShadowNode === tintedShadow) continue;
      m.receivedShadowNode = tintedShadow;
      m.needsUpdate = true;
    }
  });
}

/**
 * Luz extra de la felpa (se suma como emisión a un material Lambert):
 * - wrap lighting: rellena el terminador en vez de cortar a oscuro.
 * - translucidez: brillo lima en las puntas, más fuerte a contraluz.
 * `albedo` = color difuso del fragmento, `h` = altura de la shell (0 raíz … 1 punta).
 */
export const furLight = (albedo, h) => {
  const N = normalView;
  const L = P.sunDirView;
  const ndl = N.dot(L);
  const w = P.wrap;
  const wrapExtra = saturate(ndl.add(w).div(w.add(1))).sub(saturate(ndl)).max(0);
  const sun = P.sunRadiance.mul(1 / Math.PI);
  const back = pow(saturate(positionViewDirection.dot(L.negate())), 2.0).mul(0.8);
  const front = saturate(ndl.add(0.35)).mul(0.3);
  const trans = P.translucencyColor.mul(pow(h, 2.0)).mul(back.add(front)).mul(P.translucency);
  return albedo.mul(wrapExtra).add(trans).mul(sun);
};

