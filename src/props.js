// props.js — rocas semienterradas y barquito de papel origami.
import * as THREE from 'three/webgpu';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { Fn, color, mix, mx_noise_float, positionLocal } from 'three/tsl';
import { surfaceQuat, worldRng, world, riverFrame, riverSDFJS } from './planet.js';
import { occupy } from './flora.js';
import { WATER_RADIUS, waterParams } from './water.js';

// ---------------- rocas ----------------
function noise3(x, y, z, seed) {
  // ruido suave barato (suma de senos) para deformar las rocas
  return (
    Math.sin(x * 2.1 + seed) * Math.sin(y * 2.7 + seed * 1.3) * Math.sin(z * 1.9 + seed * 0.7) * 0.6 +
    Math.sin(x * 5.3 + seed * 2.1) * Math.sin(y * 4.7 - seed) * Math.sin(z * 5.9 + seed * 0.3) * 0.25
  );
}

function rockGeometry(seed) {
  let g = new THREE.IcosahedronGeometry(1, 2);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = BufferGeometryUtils.mergeVertices(g);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = 1 + noise3(v.x, v.y, v.z, seed) * 0.28;
    v.multiplyScalar(n);
    v.y *= v.y < 0 ? 1 : 0.85; // un poco aplanadas arriba
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/** Rocas del mundo actual (las define generateWorld; el índice 3 es la de arriba, rodeada de arbustos). */
export const ROCK_SPOTS = world.rockSpots;

export function createRocks(parent) {
  const rand = worldRng(31);
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
  mat.colorNode = Fn(() => {
    const n = mx_noise_float(positionLocal.mul(6.0)).mul(0.5).add(0.5);
    return mix(color('#77726d'), color('#9a948d'), n);
  })();
  const group = new THREE.Group();
  group.name = 'rocks';
  ROCK_SPOTS.forEach((r, i) => {
    let d = r.dir.clone();
    // si cae en el río, empujar hacia fuera
    for (let k = 0; k < 40 && riverSDFJS(d) < 0.04; k++) d.y += 0.02, d.normalize();
    const m = new THREE.Mesh(rockGeometry(i * 3.7 + 1), mat);
    m.scale.set(...r.s);
    surfaceQuat(d, rand() * 6.28, m.quaternion);
    m.position.copy(d).multiplyScalar(1.02);
    m.castShadow = m.receiveShadow = true;
    group.add(m);
    occupy(d, 0.09);
    r.dir = d;
  });
  parent.add(group);
  return group;
}

// ---------------- barco de papel ----------------
function boatGeometry() {
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const B0a = V(-0.3, 0, 0.055), B0b = V(-0.3, 0, -0.055);
  const B1a = V(0.3, 0, 0.055), B1b = V(0.3, 0, -0.055);
  const T0 = V(-0.64, 0.27, 0), T1 = V(0.64, 0.27, 0);
  const Ma = V(0, 0.23, 0.16), Mb = V(0, 0.23, -0.16);
  const SLa = V(-0.3, 0.235, 0.012), SRa = V(0.3, 0.235, 0.012);
  const SLb = V(-0.3, 0.235, -0.012), SRb = V(0.3, 0.235, -0.012);
  const Apex = V(0, 0.74, 0);
  const CreaseA = V(0, 0.24, 0.05), CreaseB = V(0, 0.24, -0.05);

  const tris = [
    // casco lado +z
    [B0a, B1a, Ma], [B0a, Ma, T0], [B1a, T1, Ma],
    // casco lado -z
    [B0b, Mb, B1b], [B0b, T0, Mb], [B1b, Mb, T1],
    // proa / popa
    [B0a, T0, B0b], [B1a, B1b, T1],
    // fondo
    [B0a, B0b, B1b], [B0a, B1b, B1a],
    // pliegues de cubierta (entre borde y base de la vela)
    [Ma, SRa, SLa], [T0, Ma, SLa], [T1, SRa, Ma],
    [Mb, SLb, SRb], [T0, SLb, Mb], [T1, Mb, SRb],
    // vela triangular con pliegue central (cara +z y cara -z)
    [SLa, CreaseA, Apex], [CreaseA, SRa, Apex],
    [SLb, Apex, CreaseB], [CreaseB, Apex, SRb],
  ];
  const pos = new Float32Array(tris.length * 9);
  tris.forEach((t, i) => t.forEach((v, j) => pos.set([v.x, v.y, v.z], i * 9 + j * 3)));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

export function createBoat(parent) {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: '#f5f5f0', roughness: 0.8, flatShading: true, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(boatGeometry(), mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.scale.setScalar(0.17);
  mesh.position.y = -0.004; // se hunde un poquito en el agua
  const boat = new THREE.Group();
  boat.name = 'paper-boat';
  boat.add(mesh);
  parent.add(boat);

  const basis = new THREE.Matrix4();
  const side = new THREE.Vector3();
  const qRock = new THREE.Quaternion();
  const e = new THREE.Euler();

  const update = (time) => {
    // deriva lenta de ida y vuelta por el tramo frontal del río
    const t = 0.47 + Math.sin(time * 0.035) * 0.1;
    const { pos, tan } = riverFrame(t);
    side.crossVectors(tan, pos).normalize();
    basis.makeBasis(tan, pos, side);
    boat.quaternion.setFromRotationMatrix(basis);
    e.set(Math.sin(time * 1.6) * 0.07, Math.sin(time * 0.7) * 0.12, Math.sin(time * 1.1 + 1) * 0.05);
    qRock.setFromEuler(e);
    boat.quaternion.multiply(qRock);
    const bob = Math.sin(time * 2.0) * 0.0025;
    boat.position.copy(pos).multiplyScalar(WATER_RADIUS + bob);
    waterParams.boatDir.value.copy(pos);
  };
  update(0);
  return { boat, update };
}
