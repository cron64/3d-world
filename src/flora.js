// flora.js — arbustos de felpa, brotes de arcilla, flores instanciadas y florecitas tipo chispa.
import * as THREE from 'three/webgpu';
import { createFurBlobs, grassParams } from './grass.js';
import { riverSDFJS, riverFrame, randomDir, surfaceQuat, worldRng, world } from './planet.js';
import { TREE_DIR } from './tree.js';

/** Lista de zonas ocupadas para no encimar objetos. */
export const occupied = [];
export function isFree(dir, clearance, minRiver = 0.03) {
  if (riverSDFJS(dir) < minRiver) return false;
  for (const o of occupied) if (o.dir.distanceTo(dir) < o.r + clearance) return false;
  return true;
}
export function occupy(dir, r) { occupied.push({ dir: dir.clone(), r }); }

/** Vacía la ocupación (al regenerar el mundo) y reserva el sitio del árbol. */
export function resetOccupied() {
  occupied.length = 0;
  occupy(TREE_DIR, 0.16);
}
resetOccupied();

const grassTop = () => 1 + grassParams.height.value * 0.75;

/** Base ortonormal tangente para una dirección. */
function tangentBasis(dir) {
  const ref = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const t = new THREE.Vector3().crossVectors(ref, dir).normalize();
  const b = new THREE.Vector3().crossVectors(dir, t);
  return { t, b };
}

// ---------------- arbustos ----------------
function bushBlobs(dir, rand, size = 1, out = []) {
  const { t, b } = tangentBasis(dir);
  const k = 3 + Math.floor(rand() * 5);
  for (let i = 0; i < k; i++) {
    const a = rand() * Math.PI * 2;
    const rr = i === 0 ? 0 : (0.025 + rand() * 0.035) * size;
    const r = (i === 0 ? 0.058 : 0.03 + rand() * 0.028) * size;
    const p = dir.clone().multiplyScalar(1 + grassParams.height.value * 0.4 + r * 0.55)
      .addScaledVector(t, Math.cos(a) * rr)
      .addScaledVector(b, Math.sin(a) * rr);
    out.push({ position: p, radius: r, tint: new THREE.Color().setHSL(0.0, 0.0, 0.9 + rand() * 0.15) });
  }
  return out;
}

export function createBushes(parent, extraBushDirs = []) {
  const rand = worldRng(23);
  const blobs = [];
  const dirs = [...extraBushDirs];

  // a lo largo de las orillas del río
  let guard = 0;
  while (dirs.length < 10 + extraBushDirs.length && guard++ < 500) {
    const tt = rand();
    const { pos, tan } = riverFrame(tt);
    const side = new THREE.Vector3().crossVectors(pos, tan).normalize().multiplyScalar(rand() < 0.5 ? -1 : 1);
    const d = pos.clone().addScaledVector(side, 0.2 + rand() * 0.06).normalize();
    if (isFree(d, 0.14, 0.05)) { dirs.push(d); occupy(d, 0.09); }
  }
  // repartidos por el resto del planeta (sobre todo por la "cintura")
  guard = 0;
  while (dirs.length < 19 && guard++ < 2000) {
    const d = randomDir(rand);
    if (Math.abs(d.y) > 0.75 && rand() < 0.7) continue;
    if (isFree(d, 0.16, 0.06)) { dirs.push(d); occupy(d, 0.09); }
  }
  dirs.forEach((d, i) => bushBlobs(d, rand, i < extraBushDirs.length ? 0.85 : 0.8 + rand() * 0.5, blobs));

  const fur = createFurBlobs(blobs, { layers: 12, heightRel: 0.22, worldDensity: 230, name: 'bushes', interactive: true });
  parent.add(fur);
  return fur;
}

// ---------------- brotes (hojas de arcilla) ----------------
export function createSprouts(parent) {
  const rand = worldRng(5);
  const group = new THREE.Group();
  group.name = 'sprouts';
  const leafMat = new THREE.MeshPhysicalNodeMaterial({
    color: '#a3e65a', roughness: 0.5, sheen: 1, sheenRoughness: 0.4, sheenColor: new THREE.Color('#f4ffd8'),
  });
  const stemMat = new THREE.MeshStandardNodeMaterial({ color: '#6fbf34', roughness: 0.6 });
  const leafGeo = new THREE.SphereGeometry(1, 24, 16);
  const stemGeo = new THREE.CylinderGeometry(0.0035, 0.005, 1, 8, 4);
  stemGeo.translate(0, 0.5, 0);

  const spots = world.sproutSpots;
  for (const d0 of spots) {
    let d = d0;
    for (let k = 0; k < 30 && !isFree(d, 0.05); k++) {
      d = d0.clone().add(randomDir(rand).multiplyScalar(0.08)).normalize();
    }
    occupy(d, 0.04);
    const s = new THREE.Group();
    const h = 0.05 + rand() * 0.05;
    const stem = new THREE.Mesh(stemGeo, stemMat);
    stem.scale.set(1, h, 1);
    stem.rotation.z = (rand() - 0.5) * 0.25;
    s.add(stem);
    const pair = rand() < 0.75 ? 2 : 1;
    for (let i = 0; i < pair; i++) {
      const leaf = new THREE.Mesh(leafGeo, leafMat);
      const big = 0.85 + rand() * 0.4;
      leaf.scale.set(0.02 * big, 0.034 * big, 0.012 * big);
      const sgn = pair === 1 ? 0 : i === 0 ? -1 : 1;
      leaf.position.set(sgn * 0.017 * big, h + 0.02 * big, 0);
      leaf.rotation.z = -sgn * 0.6;
      leaf.castShadow = true;
      s.add(leaf);
    }
    stem.castShadow = true;
    surfaceQuat(d, rand() * 6.28, s.quaternion);
    s.position.copy(d).multiplyScalar(1 + grassParams.height.value * 0.45);
    s.scale.setScalar(1.1 + rand() * 0.5);
    group.add(s);
  }
  parent.add(group);
  return group;
}

// ---------------- flores ----------------
const PETAL_COLORS = ['#ffb3c7', '#ffffff', '#ffd93b', '#9ad7ff', '#ffb3c7', '#ffffff'];

export function createFlowers(parent, count = 60) {
  const rand = worldRng(99);
  const group = new THREE.Group();
  group.name = 'flowers';

  const petalGeo = new THREE.SphereGeometry(1, 16, 10);
  const petalMat = new THREE.MeshPhysicalNodeMaterial({
    roughness: 0.55, sheen: 0.8, sheenRoughness: 0.5, sheenColor: new THREE.Color('#ffffff'),
  });
  const centerMat = new THREE.MeshPhysicalNodeMaterial({
    color: '#ffcc22', roughness: 0.45, sheen: 0.5, sheenColor: new THREE.Color('#fff2b0'),
  });
  const petals = new THREE.InstancedMesh(petalGeo, petalMat, count * 5);
  const centers = new THREE.InstancedMesh(petalGeo, centerMat, count);
  petals.castShadow = centers.castShadow = true;

  const mFlower = new THREE.Matrix4();
  const mLocal = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const tilt = new THREE.Quaternion();
  const c = new THREE.Color();
  let placed = 0, guard = 0;
  while (placed < count && guard++ < 6000) {
    const d = randomDir(rand);
    if (!isFree(d, 0.035, 0.03)) continue;
    occupy(d, 0.03);
    const size = 0.018 + Math.pow(rand(), 1.6) * 0.04;
    surfaceQuat(d, rand() * 6.28, q);
    tilt.setFromEuler(new THREE.Euler((rand() - 0.5) * 0.5, 0, (rand() - 0.5) * 0.5));
    q.multiply(tilt);
    const pos = d.clone().multiplyScalar(grassTop() + size * 0.1);
    mFlower.compose(pos, q, new THREE.Vector3(size, size, size));

    c.set(PETAL_COLORS[Math.floor(rand() * PETAL_COLORS.length)]);
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      const lq = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -a, 0.12));
      mLocal.compose(
        new THREE.Vector3(Math.cos(a) * 0.62, 0.05, Math.sin(a) * 0.62),
        lq,
        new THREE.Vector3(0.62, 0.16, 0.42)
      );
      petals.setMatrixAt(placed * 5 + k, mFlower.clone().multiply(mLocal));
      petals.setColorAt(placed * 5 + k, c);
    }
    mLocal.compose(new THREE.Vector3(0, 0.12, 0), new THREE.Quaternion(), new THREE.Vector3(0.36, 0.24, 0.36));
    centers.setMatrixAt(placed, mFlower.clone().multiply(mLocal));
    placed++;
  }
  petals.count = placed * 5;
  centers.count = placed;
  group.add(petals, centers);

  // florecitas tipo chispa
  const sparkCount = 320;
  const spark = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(1, 1),
    new THREE.MeshStandardNodeMaterial({ roughness: 0.4, emissive: new THREE.Color('#3a2600') }),
    sparkCount
  );
  const sparkColors = ['#ffe14a', '#ffc21a', '#ff9f2e', '#fff3a0'];
  let s = 0; guard = 0;
  while (s < sparkCount && guard++ < 8000) {
    const d = randomDir(rand);
    if (riverSDFJS(d) < 0.02) continue;
    if (d.distanceTo(TREE_DIR) < 0.1) continue;
    const r = 0.0035 + rand() * 0.004;
    mFlower.compose(d.clone().multiplyScalar(grassTop() - 0.004), surfaceQuat(d, rand() * 6, q), new THREE.Vector3(r, r * 0.6, r));
    spark.setMatrixAt(s, mFlower);
    spark.setColorAt(s, c.set(sparkColors[Math.floor(rand() * sparkColors.length)]));
    s++;
  }
  spark.count = s;
  group.add(spark);

  parent.add(group);
  return group;
}
