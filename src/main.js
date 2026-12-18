// main.js — renderer WebGPU (fallback WebGL2), cámara, luces, post-proceso y GUI.
import * as THREE from 'three/webgpu';
import { pass, mrt, output, normalView, screenUV, mix, vec3, vec4, float, saturation, renderOutput, uniform } from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import GUI from 'lil-gui';

import { createPlanet, bakeRiverField, generateWorld, world, DEFAULT_SEED } from './planet.js';
import { createGrass, grassParams, cursorParams, waveParams, MAX_LAYERS } from './grass.js';
import { createWater, waterParams } from './water.js';
import { createTree } from './tree.js';
import { createBushes, createSprouts, createFlowers, resetOccupied } from './flora.js';
import { createRocks, createBoat, ROCK_SPOTS } from './props.js';
import { setupSky, createClouds, createEnvScene, skyParams, cloudParams } from './sky.js';
import { lightParams, LIGHT_DEFAULTS as LD, tintShadows } from './lighting.js';

const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || Math.min(innerWidth, innerHeight) < 600;
const forceWebGL = new URLSearchParams(location.search).has('webgl');

// ---------- renderer ----------
const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping; // high-key, sin desaturar los colores vivos
renderer.toneMappingExposure = LD.exposure;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoft se unificó en PCF (+ radius) en WebGPURenderer
document.body.appendChild(renderer.domElement);
await renderer.init();

const backendName = renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2 (fallback)';
document.getElementById('info').textContent = `Island World · ${backendName} · arrastra para orbitar`;

// ---------- escena y cámara ----------
const scene = new THREE.Scene();
setupSky(scene);

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.05, 100);
camera.position.set(0, 1.15, 4.75);
scene.add(camera);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.autoRotate = true;
controls.autoRotateSpeed = 0.12; // giro lento del mundo
controls.minDistance = 2.8;
controls.maxDistance = 7;
controls.enablePan = false;
controls.target.set(0, 0.1, 0);

// environment para los reflejos del agua (cielo azul con sol, vía PMREM)
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(createEnvScene(), 0.02).texture;
scene.environmentIntensity = LD.envIntensity;

// ---------- luces: día soleado estilo Pixar (pegadas a la cámara para mantener el look al orbitar) ----------
const hemi = new THREE.HemisphereLight(LD.hemiSky, LD.hemiGround, LD.hemiIntensity); // GI falso
scene.add(hemi);

const sun = new THREE.DirectionalLight(LD.sunColor, LD.sunIntensity);
sun.position.set(-3.0, 4.2, 2.6); // arriba-izquierda-frente, relativo a la cámara
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.radius = LD.shadowRadius; // sombras muy suaves
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.01;
Object.assign(sun.shadow.camera, { left: -1.6, right: 1.6, top: 1.6, bottom: -1.6, near: 1, far: 12 });
camera.add(sun);
scene.add(sun.target); // apunta al origen del mundo (centro del planeta)

// relleno frío desde abajo-derecha (sin sombras)
const fill = new THREE.DirectionalLight(LD.fillColor, LD.fillIntensity);
fill.position.set(3.5, -2.6, 2.2);
camera.add(fill);
scene.add(fill.target);

const rim = new THREE.DirectionalLight(LD.rimColor, LD.rimIntensity);
rim.position.set(1.5, 1.2, -6); // desde atrás, para separar el planeta del fondo
camera.add(rim);
scene.add(rim.target);

// ---------- planeta ----------
// Semilla del mundo: ?seed=N en la URL (0 = mundo por defecto).
const urlSeed = Number(new URLSearchParams(location.search).get('seed'));
generateWorld(Number.isFinite(urlSeed) && urlSeed > 0 ? urlSeed : DEFAULT_SEED);
await bakeRiverField(renderer); // máscara del río + ruidos de felpa a textura
const planet = createPlanet();
scene.add(planet);

const grass = createGrass(planet);
grass.setLayers(isMobile ? 16 : 32);
const water = createWater(planet);

// Todo lo que depende de la semilla vive en un grupo que se reconstruye al cambiar de mundo.
let worldContent = null;
function buildWorldContent() {
  resetOccupied();
  worldContent = new THREE.Group();
  worldContent.name = 'world-content';
  planet.add(worldContent);
  createTree(worldContent);
  createRocks(worldContent);
  const topRock = (ROCK_SPOTS[3] ?? ROCK_SPOTS[0])?.dir;
  const rockBushDirs = !topRock ? [] : [-1, 1, 2.6].map((a) => {
    const t = new THREE.Vector3().crossVectors(topRock, new THREE.Vector3(0, 1, 0)).normalize();
    const b = new THREE.Vector3().crossVectors(t, topRock);
    return topRock.clone().addScaledVector(t, Math.cos(a) * 0.1).addScaledVector(b, Math.sin(a) * 0.09).normalize();
  });
  createBushes(worldContent, rockBushDirs);
  createSprouts(worldContent);
  createFlowers(worldContent, 60);
  tintShadows(worldContent);
}
function disposeWorldContent() {
  if (!worldContent) return;
  worldContent.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry?.dispose();
    (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m?.dispose());
  });
  planet.remove(worldContent);
  worldContent = null;
}
buildWorldContent();

/** Cambia de mundo sin recargar: regenera río/estanques/objetos, re-hornea la máscara y reubica todo. */
let regenerating = false;
async function setWorldSeed(seed) {
  if (regenerating) return;
  regenerating = true;
  try {
    generateWorld(seed);
    await bakeRiverField(renderer);
    disposeWorldContent();
    buildWorldContent();
    water.bubbles.layout();
    const url = new URL(location.href);
    if (world.seed === DEFAULT_SEED) url.searchParams.delete('seed'); else url.searchParams.set('seed', world.seed);
    history.replaceState(null, '', url);
    document.getElementById('info').textContent = `Island World · ${backendName} · mundo ${world.seed === DEFAULT_SEED ? 'por defecto' : '#' + world.seed}`;
  } finally {
    regenerating = false;
  }
}
const boat = createBoat(planet);
const clouds = createClouds(scene, 40);
tintShadows(planet); // sombras verde-azuladas en vez de grises

// ---------- post-proceso ----------
// color + normales (MRT) en un solo pase → GTAO → bloom suave → tone mapping → saturación
const pipeline = new THREE.RenderPipeline(renderer);
const scenePass = pass(scene, camera);
scenePass.setMRT(mrt({ output, normal: normalView }));
const sceneColor = scenePass.getTextureNode('output');
const aoPass = ao(scenePass.getTextureNode('depth'), scenePass.getTextureNode('normal'), camera);
aoPass.resolutionScale = 0.5;
aoPass.radius.value = 0.12;
aoPass.samples.value = 12;
const aoValue = aoPass.getTextureNode().sample(screenUV).r;
// la oclusión tiende al tinte verde-azul (nunca gris) y se puede atenuar
const aoTerm = mix(lightParams.aoTint, vec3(1), mix(float(1), aoValue, lightParams.aoIntensity));
const lit = vec4(sceneColor.rgb.mul(aoTerm), sceneColor.a);
const bloomPass = bloom(lit, LD.bloomStrength, 0.4, LD.bloomThreshold);
const grade = { saturation: uniform(LD.saturation) };
pipeline.outputColorTransform = false;
pipeline.outputNode = saturation(renderOutput(lit.add(bloomPass)), grade.saturation);

// ---------- GUI ----------
const gui = new GUI({ title: 'Island World' });
// ---------- Mundo (semillas) ----------
const worldSettings = {
  seed: world.seed,
  nuevo: async () => {
    const seed = 1 + Math.floor(Math.random() * 999999);
    worldSettings.seed = seed;
    seedCtrl.updateDisplay();
    await setWorldSeed(seed);
  },
  aplicar: () => setWorldSeed(worldSettings.seed),
  defecto: async () => {
    worldSettings.seed = DEFAULT_SEED;
    seedCtrl.updateDisplay();
    await setWorldSeed(DEFAULT_SEED);
  },
  copiar: () => navigator.clipboard?.writeText(location.href),
};
const fWorld = gui.addFolder('Mundo');
fWorld.add(worldSettings, 'nuevo').name('🎲 nuevo mundo aleatorio');
const seedCtrl = fWorld.add(worldSettings, 'seed', 0, 999999, 1).name('semilla (0 = por defecto)').onFinishChange((v) => setWorldSeed(v));
fWorld.add(worldSettings, 'aplicar').name('generar con esta semilla');
fWorld.add(worldSettings, 'defecto').name('↺ mundo por defecto');
fWorld.add(worldSettings, 'copiar').name('copiar enlace del mundo');
const settings = {
  layers: grassParams.layers.value,
  density: grassParams.density.value,
  height: grassParams.height.value,
  wind: grassParams.wind.value,
  root: '#' + grassParams.rootColor.value.getHexString(),
  tip: '#' + grassParams.tipColor.value.getHexString(),
  fur: '#' + grassParams.furTint.value.getHexString(),
  skyTop: '#' + skyParams.top.value.getHexString(),
  skyBottom: '#' + skyParams.bottom.value.getHexString(),
  rotate: controls.autoRotateSpeed,
  bloom: LD.bloomStrength,
  threshold: LD.bloomThreshold,
  exposure: renderer.toneMappingExposure,
};
const fG = gui.addFolder('Pasto');
fG.add(settings, 'layers', 4, MAX_LAYERS, 1).name('capas (shells)').onChange((v) => grass.setLayers(v));
fG.add(settings, 'density', 60, 500, 1).name('densidad').onChange((v) => (grassParams.density.value = v));
fG.add(settings, 'height', 0.02, 0.14, 0.001).name('altura').onChange((v) => (grassParams.height.value = v));
fG.add(settings, 'wind', 0, 3, 0.01).name('viento').onChange((v) => (grassParams.wind.value = v));
fG.addColor(settings, 'root').name('raíz').onChange((v) => grassParams.rootColor.value.set(v));
fG.addColor(settings, 'tip').name('puntas').onChange((v) => grassParams.tipColor.value.set(v));
fG.addColor(settings, 'fur').name('copas/arbustos').onChange((v) => grassParams.furTint.value.set(v));
fG.add(grassParams.lod, 'value', 0, 1, 0.01).name('suavizado (anti-ruido)');
fG.add(cursorParams.push, 'value', 0, 3, 0.01).name('reacción al cursor');
fG.add(cursorParams.radius, 'value', 0.05, 0.5, 0.01).name('radio del cursor');
fG.add(waveParams.strength, 'value', 0, 3, 0.01).name('onda de viento (clic)');
fG.add(waveParams.speed, 'value', 0.2, 4, 0.01).name('velocidad de la onda');
fG.add(waveParams.width, 'value', 0.05, 0.6, 0.005).name('ancho de la onda');
fG.add(waveParams.decay, 'value', 0, 2, 0.01).name('desvanecimiento');
const fS = gui.addFolder('Escena');
fS.addColor(settings, 'skyTop').name('cielo arriba').onChange((v) => skyParams.top.value.set(v));
fS.addColor(settings, 'skyBottom').name('cielo abajo').onChange((v) => skyParams.bottom.value.set(v));
fS.add(settings, 'rotate', 0, 1, 0.005).name('rotación del mundo').onChange((v) => (controls.autoRotateSpeed = v));
fS.add(settings, 'bloom', 0, 1.5, 0.01).name('bloom').onChange((v) => (bloomPass.strength.value = v));
fS.add(settings, 'threshold', 0, 2, 0.01).name('umbral bloom').onChange((v) => (bloomPass.threshold.value = v));
fS.add(settings, 'exposure', 0.3, 2.5, 0.01).name('exposición').onChange((v) => (renderer.toneMappingExposure = v));
// ---------- Iluminación ----------
const lightSettings = {
  sunColor: LD.sunColor, sunIntensity: LD.sunIntensity, shadowRadius: LD.shadowRadius,
  hemiIntensity: LD.hemiIntensity, fillIntensity: LD.fillIntensity, rimIntensity: LD.rimIntensity,
  envIntensity: LD.envIntensity, saturation: LD.saturation,
  shadowTint: '#' + lightParams.shadowTint.value.getHexString(),
  aoTint: '#' + lightParams.aoTint.value.getHexString(),
  translucencyColor: '#' + lightParams.translucencyColor.value.getHexString(),
};
const applyLight = () => {
  const L = lightSettings;
  sun.color.set(L.sunColor); sun.intensity = L.sunIntensity; sun.shadow.radius = L.shadowRadius;
  hemi.intensity = L.hemiIntensity; fill.intensity = L.fillIntensity; rim.intensity = L.rimIntensity;
  scene.environmentIntensity = L.envIntensity;
  grade.saturation.value = L.saturation;
  lightParams.shadowTint.value.set(L.shadowTint);
  lightParams.aoTint.value.set(L.aoTint);
  lightParams.translucencyColor.value.set(L.translucencyColor);
  lightParams.sunRadiance.value.set(sun.color.r, sun.color.g, sun.color.b).multiplyScalar(sun.intensity);
};
applyLight();
const fL = gui.addFolder('Iluminación');
fL.addColor(lightSettings, 'sunColor').name('color del sol').onChange(applyLight);
fL.add(lightSettings, 'sunIntensity', 0, 6, 0.01).name('intensidad del sol').onChange(applyLight);
fL.add(lightSettings, 'shadowRadius', 0, 16, 0.1).name('suavidad de sombra').onChange(applyLight);
fL.addColor(lightSettings, 'shadowTint').name('tinte de sombra').onChange(applyLight);
fL.add(lightSettings, 'hemiIntensity', 0, 3, 0.01).name('GI falso (hemisferio)').onChange(applyLight);
fL.add(lightSettings, 'fillIntensity', 0, 3, 0.01).name('relleno frío').onChange(applyLight);
fL.add(lightSettings, 'rimIntensity', 0, 4, 0.01).name('luz de contorno').onChange(applyLight);
fL.add(lightSettings, 'envIntensity', 0, 2, 0.01).name('environment').onChange(applyLight);
fL.add(lightParams.aoIntensity, 'value', 0, 1, 0.01).name('GTAO intensidad');
fL.add(aoPass.radius, 'value', 0.02, 0.5, 0.005).name('GTAO radio');
fL.addColor(lightSettings, 'aoTint').name('GTAO tinte').onChange(applyLight);
fL.add(lightParams.wrap, 'value', 0, 1.5, 0.01).name('pasto: wrap lighting');
fL.add(lightParams.translucency, 'value', 0, 1.5, 0.01).name('pasto: translucidez');
fL.addColor(lightSettings, 'translucencyColor').name('pasto: color translúcido').onChange(applyLight);
fL.add(lightSettings, 'saturation', 0, 2, 0.01).name('saturación (grading)').onChange(applyLight);
fL.close();

// ---------- Agua ----------
const WATER_KEYS = {
  'Color y profundidad': [
    ['shallow', 'color orilla'], ['deep', 'color profundo'], ['depthWidth', 'ancho de la pendiente', 0.01, 0.2, 0.001],
    ['bodyGlow', 'luz propia', 0, 1, 0.01], ['clarity', 'claridad en lo profundo', 0, 1, 0.01],
  ],
  'Cáusticas': [
    ['causticIntensity', 'intensidad', 0, 3, 0.01], ['causticScale', 'escala', 5, 90, 0.1],
    ['causticSpeed', 'velocidad', 0, 1.5, 0.01], ['causticSharpness', 'grosor de línea', 0.02, 0.5, 0.005],
    ['cellShade', 'sombra de celdas', 0, 1, 0.01], ['causticColor', 'color'],
  ],
  'Olas': [
    ['waveStrength', 'fuerza', 0, 4, 0.01], ['waveScale', 'escala', 3, 60, 0.1], ['waveSpeed', 'velocidad', 0, 4, 0.01],
  ],
  'Reflexión': [
    ['reflection', 'reflejo fresnel', 0, 2, 0.01], ['fresnelPower', 'potencia fresnel', 0.5, 8, 0.01], ['reflectionColor', 'color del reflejo'],
    ['glint', 'destellos del sol', 0, 5, 0.01], ['glintSharpness', 'nitidez destellos', 10, 1000, 1],
  ],
  'Refracción': [['refraction', 'distorsión del lecho', 0, 0.06, 0.0005]],
  'Subsurface scattering': [
    ['sss', 'intensidad', 0, 3, 0.01], ['sssColor', 'color'], ['sssPower', 'concentración', 0.5, 12, 0.1],
    ['sssDistortion', 'distorsión normal', 0, 1, 0.01], ['edgeGlow', 'brillo en lo poco profundo', 0, 1.5, 0.01],
  ],
  'Espuma y anillos': [
    ['edgeFoam', 'espuma orilla', 0, 1.5, 0.01], ['foamWidth', 'ancho espuma', 0.002, 0.05, 0.001],
    ['ringAmp', 'anillos (relieve)', 0, 3, 0.01], ['ringFoam', 'anillos (brillo)', 0, 2, 0.01],
    ['ringFreq', 'frecuencia anillos', 40, 400, 1], ['ringSpeed', 'velocidad anillos', 0, 10, 0.01], ['ringDecay', 'alcance (atenuación)', 5, 60, 0.1],
  ],
  'Burbujas': [['bubbleOpacity', 'opacidad', 0, 1.5, 0.01]],
};
const waterSettings = {};
const waterPhysical = { roughness: 0.04, transmission: 0, ior: 1.33, thickness: 0.04, envMapIntensity: 0.3, bubbleSize: 1 };
const waterCtrls = [];
const isColorParam = (k) => waterParams[k].value.isColor;
for (const keys of Object.values(WATER_KEYS)) for (const [k] of keys) {
  waterSettings[k] = isColorParam(k) ? '#' + waterParams[k].value.getHexString() : waterParams[k].value;
}
const applyWater = () => {
  for (const [k, v] of Object.entries(waterSettings)) {
    if (isColorParam(k)) waterParams[k].value.set(v); else waterParams[k].value = v;
  }
  water.setPhysical(waterPhysical);
  water.bubbles.setScale(waterPhysical.bubbleSize);
};
const WATER_PRESETS = {
  'Referencia (turquesa)': {},
  'Cristalina': { shallow: '#8ff8ff', deep: '#29c3ea', bodyGlow: 0.4, clarity: 1, causticIntensity: 1.4, cellShade: 0.15, reflection: 0.7, sss: 0.4, edgeGlow: 0.5, refraction: 0.018, physical: { transmission: 0.35, roughness: 0.03 } },
  'Tropical profunda': { shallow: '#3ee6f0', deep: '#0378b8', depthWidth: 0.1, bodyGlow: 0.5, clarity: 0.45, causticIntensity: 0.7, cellShade: 0.35, reflection: 0.5, sss: 0.8, sssColor: '#4cf0e0' },
  'Estilizada plana': { shallow: '#6af2ff', deep: '#18b8e6', bodyGlow: 0.85, causticIntensity: 1.2, causticSharpness: 0.08, cellShade: 0.1, waveStrength: 0.5, reflection: 0.3, glint: 0.6, sss: 0.2, edgeFoam: 0.6 },
};
const WATER_DEFAULTS = { ...waterSettings };
const WATER_PHYS_DEFAULTS = { ...waterPhysical };
const fW = gui.addFolder('Agua');
fW.add({ preset: 'Referencia (turquesa)' }, 'preset', Object.keys(WATER_PRESETS)).name('preset').onChange((name) => {
  const { physical = {}, ...vals } = WATER_PRESETS[name];
  Object.assign(waterSettings, WATER_DEFAULTS, vals);
  Object.assign(waterPhysical, WATER_PHYS_DEFAULTS, physical);
  applyWater();
  waterCtrls.forEach((c) => c.updateDisplay());
});
const fWm = fW.addFolder('Material físico');
waterCtrls.push(
  fWm.add(waterPhysical, 'roughness', 0, 0.5, 0.005).name('rugosidad').onChange(applyWater),
  fWm.add(waterPhysical, 'envMapIntensity', 0, 2, 0.01).name('reflejo del entorno').onChange(applyWater),
  fWm.add(waterPhysical, 'transmission', 0, 1, 0.01).name('transmisión (refracción real)').onChange(applyWater),
  fWm.add(waterPhysical, 'ior', 1, 2, 0.01).name('IOR').onChange(applyWater),
  fWm.add(waterPhysical, 'thickness', 0, 0.2, 0.001).name('grosor').onChange(applyWater),
);
for (const [folderName, keys] of Object.entries(WATER_KEYS)) {
  const f = fW.addFolder(folderName);
  f.close();
  for (const [k, label, min, max, step] of keys) {
    waterCtrls.push(isColorParam(k)
      ? f.addColor(waterSettings, k).name(label).onChange(applyWater)
      : f.add(waterSettings, k, min, max, step).name(label).onChange(applyWater));
  }
  if (folderName === 'Burbujas') waterCtrls.push(f.add(waterPhysical, 'bubbleSize', 0.2, 3, 0.01).name('tamaño').onChange(applyWater));
}
fWm.close();

// ---------- Nubes ----------
const cloudSettings = {
  opacity: cloudParams.opacity.value,
  softness: cloudParams.softness.value,
  puff: cloudParams.puff.value,
  puffScale: cloudParams.puffScale.value,
  edgeNoise: cloudParams.edgeNoise.value,
  shade: cloudParams.shade.value,
  evolve: cloudParams.evolve.value,
  light: '#' + cloudParams.lightColor.value.getHexString(),
  shadow: '#' + cloudParams.shadowColor.value.getHexString(),
  size: 1,
  flatten: 0.72,
  drift: cloudParams.drift,
};
const applyClouds = () => {
  const c = cloudSettings;
  for (const k of ['opacity', 'softness', 'puff', 'puffScale', 'edgeNoise', 'shade', 'evolve']) cloudParams[k].value = c[k];
  cloudParams.lightColor.value.set(c.light);
  cloudParams.shadowColor.value.set(c.shadow);
  cloudParams.drift = c.drift;
  clouds.layout(c.size, c.flatten);
};
const CLOUD_PRESETS = {
  'Suaves (original)': { opacity: 0.92, softness: 0.55, puff: 0, puffScale: 1.6, edgeNoise: 0, shade: 0.15, size: 1, flatten: 0.72, light: '#ffffff', shadow: '#c4dcf4' },
  'Esponjosas (referencia)': { opacity: 0.9, softness: 0.45, puff: 0.6, puffScale: 1.1, edgeNoise: 0.35, shade: 0.45, size: 1.15, flatten: 0.7, light: '#ffffff', shadow: '#a9c8ea' },
  'Algodón': { opacity: 0.95, softness: 0.3, puff: 0.8, puffScale: 1.8, edgeNoise: 0.2, shade: 0.55, size: 1.1, flatten: 0.8, light: '#ffffff', shadow: '#b5cdea' },
  'Bruma': { opacity: 0.55, softness: 0.9, puff: 0.25, puffScale: 0.7, edgeNoise: 0.6, shade: 0.2, size: 1.4, flatten: 0.55, light: '#f4f9ff', shadow: '#c9def4' },
};
const fC = gui.addFolder('Nubes');
const cloudCtrls = [];
fC.add({ preset: 'Esponjosas (referencia)' }, 'preset', Object.keys(CLOUD_PRESETS)).name('preset').onChange((name) => {
  Object.assign(cloudSettings, CLOUD_PRESETS[name]);
  applyClouds();
  cloudCtrls.forEach((c) => c.updateDisplay());
});
cloudCtrls.push(
  fC.add(cloudSettings, 'opacity', 0, 1, 0.01).name('opacidad').onChange(applyClouds),
  fC.add(cloudSettings, 'softness', 0, 1.5, 0.01).name('suavidad de borde').onChange(applyClouds),
  fC.add(cloudSettings, 'puff', 0, 1.5, 0.01).name('ruido / abultado').onChange(applyClouds),
  fC.add(cloudSettings, 'puffScale', 0.3, 6, 0.01).name('tamaño del ruido').onChange(applyClouds),
  fC.add(cloudSettings, 'edgeNoise', 0, 1.5, 0.01).name('bordes deshilachados').onChange(applyClouds),
  fC.add(cloudSettings, 'shade', 0, 1, 0.01).name('contraste luz/sombra').onChange(applyClouds),
  fC.addColor(cloudSettings, 'light').name('color luz').onChange(applyClouds),
  fC.addColor(cloudSettings, 'shadow').name('color sombra').onChange(applyClouds),
  fC.add(cloudSettings, 'size', 0.4, 2.5, 0.01).name('tamaño nubes').onChange(applyClouds),
  fC.add(cloudSettings, 'flatten', 0.3, 1.2, 0.01).name('aplanado').onChange(applyClouds),
  fC.add(cloudSettings, 'evolve', 0, 0.3, 0.001).name('animación del ruido').onChange(applyClouds),
  fC.add(cloudSettings, 'drift', 0, 0.02, 0.0002).name('rotación de nubes').onChange(applyClouds),
);
Object.assign(cloudSettings, CLOUD_PRESETS['Esponjosas (referencia)']);
applyClouds();
cloudCtrls.forEach((c) => c.updateDisplay());

if (isMobile) gui.close();

// ---------- calidad adaptativa ----------
// Tras unos segundos mide los fps; si no llega a ~50, baja primero el pixel ratio y luego las capas.
const quality = { warmup: 120, frames: 0, start: 0, done: new URLSearchParams(location.search).get('auto') === 'off' };
function adaptQuality(now) {
  if (quality.done) return;
  if (quality.warmup > 0) { quality.warmup--; return; } // ignora la compilación de shaders
  if (!quality.start) { quality.start = now; quality.frames = 0; return; }
  quality.frames++;
  const elapsed = now - quality.start;
  if (elapsed < 2500) return;
  const fps = (quality.frames * 1000) / elapsed;
  quality.start = 0;
  if (fps >= 50) { quality.done = true; return; }
  if (renderer.getPixelRatio() > 1) renderer.setPixelRatio(Math.max(1, renderer.getPixelRatio() - 0.25));
  else if (grassParams.layers.value > 16) { grass.setLayers(grassParams.layers.value - 4); settings.layers = grassParams.layers.value; gui.controllersRecursive().forEach((c) => c.updateDisplay()); }
  else quality.done = true;
  console.info(`[calidad] ${fps.toFixed(0)} fps → pixelRatio ${renderer.getPixelRatio()}, capas ${grassParams.layers.value}`);
}

// ---------- cursor sobre el pasto ----------
// Intersección rayo-esfera analítica (más barata que un Raycaster contra 32 capas) → punto en espacio local.
const pointer = { ndc: new THREE.Vector2(), inside: false };
const cursor = { has: false, dir: new THREE.Vector3(0, 0, 1), prev: new THREE.Vector3(0, 0, 1), vel: new THREE.Vector3() };
const _ray = new THREE.Ray();
const _hit = new THREE.Vector3();
const _center = new THREE.Vector3();
const _invPlanet = new THREE.Matrix4();
renderer.domElement.addEventListener('pointermove', (e) => {
  pointer.ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  pointer.inside = true;
});
renderer.domElement.addEventListener('pointerleave', () => { pointer.inside = false; });

/** Punto del planeta bajo unas coordenadas NDC (dirección local unitaria) o null. */
function pickPlanetDir(ndc) {
  _ray.origin.setFromMatrixPosition(camera.matrixWorld);
  _ray.direction.set(ndc.x, ndc.y, 0.5).unproject(camera).sub(_ray.origin).normalize();
  planet.getWorldPosition(_center);
  const sphere = new THREE.Sphere(_center, 1 + grassParams.height.value * 0.6);
  if (!_ray.intersectSphere(sphere, _hit)) return null;
  _invPlanet.copy(planet.matrixWorld).invert();
  return _hit.applyMatrix4(_invPlanet).normalize().clone();
}

// ---------- clic → onda de viento que recorre todo el pasto ----------
// Sólo cuenta como clic si no hubo arrastre (arrastrar sigue orbitando la cámara).
const press = { x: 0, y: 0, t: 0 };
let waveSlot = 0;
renderer.domElement.addEventListener('pointerdown', (e) => { press.x = e.clientX; press.y = e.clientY; press.t = performance.now(); });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6 || performance.now() - press.t > 450) return;
  const dir = pickPlanetDir(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1));
  if (!dir) return;
  const slot = waveParams.slots[waveSlot];
  waveSlot = (waveSlot + 1) % waveParams.slots.length;
  slot.dir.value.copy(dir);
  slot.start.value = waveParams.clock.value;
});

function updateCursor(dt) {
  let target = 0;
  if (pointer.inside) {
    _ray.origin.setFromMatrixPosition(camera.matrixWorld);
    _ray.direction.set(pointer.ndc.x, pointer.ndc.y, 0.5).unproject(camera).sub(_ray.origin).normalize();
    planet.getWorldPosition(_center);
    const sphere = new THREE.Sphere(_center, 1 + grassParams.height.value * 0.6);
    if (_ray.intersectSphere(sphere, _hit)) {
      _invPlanet.copy(planet.matrixWorld).invert();
      const local = _hit.applyMatrix4(_invPlanet).normalize();
      if (!cursor.has) { cursor.dir.copy(local); cursor.prev.copy(local); cursor.has = true; }
      cursor.dir.lerp(local, 1 - Math.exp(-dt * 25)).normalize();
      target = 1;
    }
  }
  // velocidad tangente suavizada (para peinar el pasto en la dirección del movimiento)
  const v = cursor.dir.clone().sub(cursor.prev).divideScalar(Math.max(dt, 1e-3)).multiplyScalar(0.06);
  if (v.length() > 0.08) v.setLength(0.08);
  cursor.vel.lerp(v, 1 - Math.exp(-dt * 8));
  cursor.prev.copy(cursor.dir);
  // entra rápido, sale despacio (el pasto vuelve a su sitio con el temblor)
  const k = target > cursorParams.strength.value ? 10 : 2.5;
  cursorParams.strength.value += (target - cursorParams.strength.value) * (1 - Math.exp(-dt * k));
  if (cursorParams.strength.value < 0.001 && !target) cursor.has = false;
  cursorParams.dir.value.copy(cursor.dir);
  cursorParams.vel.value.copy(cursor.vel);
}

// dirección del sol en espacio de vista (para SSS y destellos del agua)
const _sunW = new THREE.Vector3();
const _tgtW = new THREE.Vector3();
function updateSunDir() {
  sun.getWorldPosition(_sunW);
  sun.target.getWorldPosition(_tgtW);
  waterParams.sunDirView.value.copy(_sunW.sub(_tgtW).normalize()).transformDirection(camera.matrixWorldInverse);
  lightParams.sunDirView.value.copy(waterParams.sunDirView.value);
}

// ---------- loop ----------
const timer = new THREE.Timer();
timer.connect(document);
renderer.setAnimationLoop(() => {
  timer.update();
  const dt = Math.min(timer.getDelta(), 0.1);
  const t = timer.getElapsed();
  controls.update(dt);
  waveParams.clock.value = t;
  updateCursor(dt);
  updateSunDir();
  boat.update(t);
  water.update(t);
  clouds.update(dt);
  pipeline.render();
  adaptQuality(performance.now());
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// acceso para depuración
Object.assign(window, { THREE, renderer, scene, camera, controls, planet, waterParams, cloudParams, water, setWorldSeed, world, waveParams, pickPlanetDir, lightParams, aoPass, sun, fill, rim, hemi });
