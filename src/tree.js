// tree.js — árbol con tronco curvado, ramas cortas y copa de bolas de felpa.
import * as THREE from 'three/webgpu';
import { Fn, color, mix, mx_noise_float, positionLocal, vec3 } from 'three/tsl';
import { createFurBlobs, grassParams } from './grass.js';
import { surfaceQuat, worldRng, world } from './planet.js';

/** Dirección del árbol: la decide el generador de mundo (misma instancia, se actualiza en sitio). */
export const TREE_DIR = world.treeDir;

/** Cilindro cónico doblado según una curva cuadrática (bend en X local). */
function bentCylinder(rTop, rBottom, height, bend, radial = 14, segs = 18) {
  const g = new THREE.CylinderGeometry(rTop, rBottom, height, radial, segs, false);
  g.translate(0, height / 2, 0);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const k = y / height;
    pos.setX(i, pos.getX(i) + bend * k * k);
    // raíces ensanchadas
    const flare = 1 + Math.max(0, 0.18 - k) * 3.2;
    pos.setX(i, pos.getX(i) * (k < 0.18 ? flare : 1));
    pos.setZ(i, pos.getZ(i) * (k < 0.18 ? flare : 1));
  }
  g.computeVertexNormals();
  return g;
}

export function createTree(parent) {
  const rand = worldRng(11);
  const tree = new THREE.Group();
  tree.name = 'tree';

  const bark = new THREE.MeshStandardNodeMaterial({ roughness: 0.88 });
  bark.colorNode = Fn(() => {
    const n = mx_noise_float(positionLocal.mul(vec3(40, 6, 40))).mul(0.5).add(0.5);
    return mix(color('#6e4420'), color('#9c6a36'), n);
  })();

  const H = 0.36;
  const trunk = new THREE.Mesh(bentCylinder(0.028, 0.048, H, 0.07), bark);
  trunk.castShadow = trunk.receiveShadow = true;
  tree.add(trunk);

  // ramas cortas
  const branches = [
    { y: 0.62, rot: 0.9, yaw: 0.3, len: 0.15 },
    { y: 0.74, rot: -0.85, yaw: 2.4, len: 0.13 },
    { y: 0.82, rot: 0.7, yaw: 4.3, len: 0.1 },
  ];
  for (const b of branches) {
    const m = new THREE.Mesh(bentCylinder(0.01, 0.018, b.len, 0.03, 8, 8), bark);
    const k = b.y;
    m.position.set(0.07 * k * k, H * k, 0);
    m.rotation.set(0, b.yaw, b.rot);
    m.castShadow = true;
    tree.add(m);
  }

  // copa: 9–10 bolas de felpa
  const crownCenter = new THREE.Vector3(0.07, H + 0.05, 0);
  const blobs = [{ position: crownCenter.clone(), radius: 0.12 }];
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + rand() * 0.4;
    const up = rand();
    const p = new THREE.Vector3(
      Math.cos(a) * (0.12 + rand() * 0.05),
      -0.03 + up * 0.13,
      Math.sin(a) * (0.11 + rand() * 0.05)
    ).add(crownCenter);
    blobs.push({ position: p, radius: 0.065 + rand() * 0.04, tint: new THREE.Color().setHSL(0, 0, 0.92 + rand() * 0.12) });
  }
  // dos bolitas al pie del árbol
  blobs.push({ position: new THREE.Vector3(0.09, 0.02, 0.05), radius: 0.055 });
  blobs.push({ position: new THREE.Vector3(-0.07, 0.01, -0.06), radius: 0.045 });

  const crown = createFurBlobs(blobs, { layers: 16, heightRel: 0.18, worldDensity: 230, name: 'crown' });
  tree.add(crown);

  surfaceQuat(TREE_DIR, 0.6, tree.quaternion);
  tree.position.copy(TREE_DIR).multiplyScalar(1.005);
  tree.scale.setScalar(1.15);
  parent.add(tree);
  return tree;
}
