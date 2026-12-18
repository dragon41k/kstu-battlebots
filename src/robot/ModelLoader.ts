import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { RobotSpec } from '../types';
import { KSTU_MAX_DIM_XZ, KSTU_MAX_DIM_Y } from './RobotCatalog';

export interface WheelColliderSpec {
  x: number;
  y: number;
  z: number;
  radius: number;
  halfWidth: number;
}

export interface ChassisColliderSpec {
  cx: number;
  cy: number;
  cz: number;
  hx: number;
  hy: number;
  hz: number;
}

export interface LoadedRobotModel {
  root: THREE.Group;
  wheels: THREE.Object3D[];
  leftWheels: THREE.Object3D[];
  rightWheels: THREE.Object3D[];
  wheelColliders: WheelColliderSpec[];
  chassisCollider: ChassisColliderSpec | null;
  lowestColliderY: number;
  weaponNode: THREE.Object3D | null;
  sawDiscNode: THREE.Object3D | null;
  beaconMaterials: THREE.MeshStandardMaterial[];
  weaponSpinAxis: 'x' | 'y';
  weaponPivotOffsetZ: number;
}

const gltfLoader = new GLTFLoader();
const stlLoader = new STLLoader();

function configureShadows(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });
}

function wrapNodeInPivot(
  target: THREE.Object3D,
  sceneRoot: THREE.Object3D,
  pivotName: string,
  worldPivotPoint: THREE.Vector3,
): THREE.Group {
  const parent = target.parent ?? sceneRoot;
  parent.updateMatrixWorld(true);
  const localPivot = parent.worldToLocal(worldPivotPoint.clone());
  const pivot = new THREE.Group();
  pivot.name = pivotName;
  pivot.position.copy(localPivot);
  parent.add(pivot);
  pivot.updateMatrixWorld(true);
  pivot.attach(target);
  return pivot;
}

function collectAnimatedParts(
  sceneRoot: THREE.Object3D,
  spec: RobotSpec,
): {
  wheels: THREE.Object3D[];
  leftWheels: THREE.Object3D[];
  rightWheels: THREE.Object3D[];
  weaponNode: THREE.Object3D | null;
  sawDiscNode: THREE.Object3D | null;
  weaponCenterZ: number | null;
  beaconMaterials: THREE.MeshStandardMaterial[];
} {
  sceneRoot.updateMatrixWorld(true);
  const rawWheels: THREE.Object3D[] = [];
  let weaponTarget: THREE.Object3D | null = null;
  let sawDiscTarget: THREE.Object3D | null = null;
  const beaconMaterials: THREE.MeshStandardMaterial[] = [];

  const hasWheelAncestor = (node: THREE.Object3D): boolean => {
    let p = node.parent;
    while (p && p !== sceneRoot) {
      const pn = p.name.toLowerCase();
      if (pn.startsWith('wheel') || pn.includes('wheel')) return true;
      p = p.parent;
    }
    return false;
  };

  sceneRoot.traverse((node) => {
    const name = node.name.toLowerCase();
    if ((name.startsWith('wheel_') || /^wheel\d/.test(name) || name.includes('wheel')) && !hasWheelAncestor(node)) {
      rawWheels.push(node);
    } else if ((name === 'sawdisc' || name.includes('sawdisc')) && !sawDiscTarget) {
      sawDiscTarget = node;
    } else if (
      (name === 'weapon' || name.includes('spinner') || name.includes('drum') || name.includes('flipper')) &&
      !weaponTarget
    ) {
      weaponTarget = node;
    }
    if ((node as THREE.Mesh).isMesh) {
      const mat = (node as THREE.Mesh).material;
      const mats = Array.isArray(mat) ? mat : [mat];
      for (const m of mats) {
        if (m && m instanceof THREE.MeshStandardMaterial) {
          if (m.name.toLowerCase().includes('beacon')) {
            beaconMaterials.push(m);
          }
        }
      }
    }
  });

  // Wrap each wheel in a pivot at its exact hub center so it rotates around its own axle
  const leftWheels: THREE.Object3D[] = [];
  const rightWheels: THREE.Object3D[] = [];
  const wheels: THREE.Object3D[] = rawWheels.map((wheel) => {
    const box = new THREE.Box3().setFromObject(wheel);
    const centerWorld = box.getCenter(new THREE.Vector3());
    const pivot = wrapNodeInPivot(wheel, sceneRoot, `${wheel.name}_pivot`, centerWorld);
    if (centerWorld.x < 0) {
      leftWheels.push(pivot);
    } else {
      rightWheels.push(pivot);
    }
    return pivot;
  });

  // Wrap weaponNode at its authored node origin when present (all 10 legend GLBs),
  // otherwise use rear-hinge / center-of-bounds for Sculta models.
  let weaponNode: THREE.Object3D | null = null;
  let weaponCenterZ: number | null = null;
  if (weaponTarget) {
    const target = weaponTarget as THREE.Object3D;
    const box = new THREE.Box3().setFromObject(target);
    const centerWorld = box.getCenter(new THREE.Vector3());
    weaponCenterZ = centerWorld.z;
    let pivotWorld: THREE.Vector3;
    if (target.position.lengthSq() > 1e-4) {
      pivotWorld = target.getWorldPosition(new THREE.Vector3());
    } else if (spec.id === 'bastion_lf') {
      pivotWorld = new THREE.Vector3(centerWorld.x, box.max.y - 0.025, box.max.z - 0.03);
    } else if (spec.weaponType === 'flipper' || spec.weaponType === 'wedge' || spec.weaponType === 'lifter' || spec.weaponType === 'lifter_spinner') {
      pivotWorld = new THREE.Vector3(centerWorld.x, box.min.y + 0.02, box.max.z - 0.04);
    } else if (spec.weaponType === 'hammer' || spec.weaponType === 'hammersaw' || spec.weaponType === 'crusher') {
      pivotWorld = new THREE.Vector3(centerWorld.x, box.min.y + 0.035, box.max.z - 0.04);
    } else {
      pivotWorld = centerWorld;
    }
    weaponNode = wrapNodeInPivot(target, sceneRoot, 'weapon_pivot', pivotWorld);
    if (spec.id === 'shatter') {
      // Extend hammer arm forward so head lands cleanly in front of Shatter's wedge
      target.scale.z = 1.42;
      target.updateMatrixWorld(true);
    }
  }

  let sawDiscNode: THREE.Object3D | null = null;
  if (sawDiscTarget) {
    const disc = sawDiscTarget as THREE.Object3D;
    const discPos =
      disc.position.lengthSq() > 1e-4
        ? disc.getWorldPosition(new THREE.Vector3())
        : new THREE.Box3().setFromObject(disc).getCenter(new THREE.Vector3());
    if (weaponCenterZ === null) weaponCenterZ = discPos.z;
    sawDiscNode = wrapNodeInPivot(disc, sceneRoot, 'sawdisc_pivot', discPos);
    if (weaponNode) {
      weaponNode.attach(sawDiscNode);
    }
  }

  return { wheels, leftWheels, rightWheels, weaponNode, sawDiscNode, weaponCenterZ, beaconMaterials };
}

function normalizeModelToSpec(
  model: THREE.Object3D,
  spec: RobotSpec,
  rotateZupToYup: boolean,
  isBuiltIn = true,
): THREE.Group {
  const wrapper = new THREE.Group();
  const container = new THREE.Group();
  container.add(model);

  if (rotateZupToYup) {
    // Raw CAD STLs are often Z-up; Three.js is Y-up.
    model.rotation.x = -Math.PI / 2;
  }

  container.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(container);
  const rawSize = rawBox.getSize(new THREE.Vector3());

  let finalScale = 1;
  if (!isBuiltIn) {
    const targetW = Math.min(spec.dimensions.width, KSTU_MAX_DIM_XZ);
    const targetL = Math.min(spec.dimensions.length, KSTU_MAX_DIM_XZ);
    const targetH = Math.min(spec.dimensions.height, KSTU_MAX_DIM_Y);

    const sx = rawSize.x > 1e-4 ? targetW / rawSize.x : 1;
    const sz = rawSize.z > 1e-4 ? targetL / rawSize.z : 1;
    const sy = rawSize.y > 1e-4 ? targetH / rawSize.y : 1;
    const uniformScale = Math.min(sx, sy, sz);
    const maxRatio = Math.max(sx, sy, sz) / Math.max(0.001, Math.min(sx, sy, sz));
    finalScale = maxRatio > 1.35 || rawSize.x > KSTU_MAX_DIM_XZ || rawSize.z > KSTU_MAX_DIM_XZ ? uniformScale : 1;
  }

  container.scale.setScalar(finalScale);
  container.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(container);
  const center = scaledBox.getCenter(new THREE.Vector3());
  const hy = spec.dimensions.height * 0.48;
  // Align wheel/chassis bottom (scaledBox.min.y) flush with physics collider bottom (-hy).
  if (rotateZupToYup) {
    container.position.set(-center.x, -scaledBox.min.y - hy, -center.z);
  } else {
    model.position.set(
      -center.x / finalScale,
      (-scaledBox.min.y - hy) / finalScale,
      -center.z / finalScale,
    );
  }

  wrapper.add(container);
  wrapper.updateMatrixWorld(true);
  configureShadows(wrapper);
  return wrapper;
}

export async function loadRobotModelFromUrl(
  url: string,
  spec: RobotSpec,
  isBuiltIn = true,
): Promise<LoadedRobotModel> {
  const gltf = await gltfLoader.loadAsync(url);
  const root = normalizeModelToSpec(gltf.scene, spec, false, isBuiltIn);
  root.updateMatrixWorld(true);
  const { wheels, leftWheels, rightWheels, weaponNode, sawDiscNode, weaponCenterZ, beaconMaterials } =
    collectAnimatedParts(gltf.scene, spec);

  // All 26 built-in Sculta/BattleBots GLBs export forward strictly along -Z.
  // Rotate the centered container around origin by PI so body-frame +Z is forward.
  if (isBuiltIn) {
    root.children[0].rotation.y = Math.PI;
    root.updateMatrixWorld(true);
  } else if (weaponCenterZ !== null && weaponCenterZ < -0.01) {
    root.children[0].rotation.y = Math.PI;
    root.updateMatrixWorld(true);
  } else if (weaponNode) {
    const wp = new THREE.Vector3();
    weaponNode.getWorldPosition(wp);
    if (wp.z < -0.05) {
      root.children[0].rotation.y = Math.PI;
      root.updateMatrixWorld(true);
    }
  }

  if (spec.id === 'hydra') {
    if (weaponNode) {
      weaponNode.position.y += 0.015;
    }
    const isUnderWeapon = (obj: THREE.Object3D): boolean => {
      let cur: THREE.Object3D | null = obj;
      while (cur) {
        if (cur === weaponNode) return true;
        cur = cur.parent;
      }
      return false;
    };
    gltf.scene.traverse((node) => {
      if (!(node as THREE.Mesh).isMesh) return;
      const mesh = node as THREE.Mesh;
      const inWeapon = isUnderWeapon(mesh);
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          const mn = m.name.toLowerCase();
          if (mn.includes('hydra_dark')) {
            m.color.setHex(0x1e293b);
            m.metalness = 0.45;
            m.roughness = 0.45;
          } else if (mn.includes('hydra_lime')) {
            m.metalness = 0.3;
            m.roughness = 0.35;
          } else if (mn.includes('hydra_purple')) {
            m.color.setHex(0x7e22ce);
            m.metalness = 0.38;
            m.roughness = 0.38;
          }
          if (inWeapon) {
            m.polygonOffset = true;
            m.polygonOffsetFactor = -2;
            m.polygonOffsetUnits = -2;
            m.side = THREE.DoubleSide;
          }
          m.needsUpdate = true;
        }
      }
    });
  }

  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();

  const wheelColliders: WheelColliderSpec[] = wheels.map((w) => {
    const box = new THREE.Box3().setFromObject(w).applyMatrix4(invRoot);
    const c = box.getCenter(new THREE.Vector3());
    const sz = box.getSize(new THREE.Vector3());
    return {
      x: c.x,
      y: c.y,
      z: c.z,
      radius: Math.max(0.04, Math.max(sz.y, sz.z) * 0.5),
      halfWidth: Math.max(0.02, sz.x * 0.5),
    };
  });

  let rawChassisBox: THREE.Box3 | null = null;
  gltf.scene.traverse((node) => {
    if (node.name.toLowerCase() === 'chassis' && !rawChassisBox) {
      rawChassisBox = new THREE.Box3().setFromObject(node).applyMatrix4(invRoot);
    }
  });

  let chassisCollider: ChassisColliderSpec | null = null;
  if (rawChassisBox) {
    const cb = rawChassisBox as THREE.Box3;
    const minWheelBottom =
      wheelColliders.length > 0 ? Math.min(...wheelColliders.map((wc) => wc.y - wc.radius)) : cb.min.y;
    const c = cb.getCenter(new THREE.Vector3());
    const sz = cb.getSize(new THREE.Vector3());
    let minY = cb.min.y;
    let maxY = Math.max(cb.max.y, minY + 0.08);
    let hx = Math.max(0.12, sz.x * 0.48);
    let hz = Math.max(0.12, sz.z * 0.48);

    if (spec.highClearance) {
      hx = Math.min(hx, 0.22);
    } else if (wheelColliders.length > 0) {
      minY = Math.max(cb.min.y, minWheelBottom + 0.018);
      maxY = Math.max(cb.max.y, minY + 0.08);
      hx *= 0.94;
      hz *= 0.95;
    }
    chassisCollider = {
      cx: c.x,
      cy: (minY + maxY) * 0.5,
      cz: c.z,
      hx,
      hy: (maxY - minY) * 0.5,
      hz,
    };
  }

  const lowestColliderY =
    wheelColliders.length > 0
      ? Math.min(...wheelColliders.map((wc) => wc.y - wc.radius))
      : chassisCollider
        ? chassisCollider.cy - chassisCollider.hy
        : -spec.dimensions.height * 0.48;

  return {
    root,
    wheels,
    leftWheels,
    rightWheels,
    wheelColliders,
    chassisCollider,
    lowestColliderY,
    weaponNode,
    sawDiscNode,
    beaconMaterials,
    weaponSpinAxis: spec.weaponType === 'horiz_spinner' ? 'y' : 'x',
    weaponPivotOffsetZ: spec.dimensions.length * 0.45,
  };
}

export async function loadCustomRobotFile(file: File, spec: RobotSpec): Promise<LoadedRobotModel> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'stl') {
    const buffer = await file.arrayBuffer();
    const geom = stlLoader.parse(buffer);
    geom.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.accentHex),
      metalness: 0.72,
      roughness: 0.3,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = 'chassis';
    const root = normalizeModelToSpec(mesh, spec, true, false);
    return {
      root,
      wheels: [],
      leftWheels: [],
      rightWheels: [],
      wheelColliders: [],
      chassisCollider: null,
      lowestColliderY: -spec.dimensions.height * 0.48,
      weaponNode: null,
      sawDiscNode: null,
      beaconMaterials: [],
      weaponSpinAxis: spec.weaponType === 'horiz_spinner' ? 'y' : 'x',
      weaponPivotOffsetZ: spec.dimensions.length * 0.45,
    };
  }

  if (ext === 'glb' || ext === 'gltf') {
    const objectUrl = URL.createObjectURL(file);
    try {
      return await loadRobotModelFromUrl(objectUrl, spec, false);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  throw new Error('Поддерживаются только форматы .GLB, .GLTF и .STL');
}

export async function loadPropGlb(url: string): Promise<THREE.Group> {
  const gltf = await gltfLoader.loadAsync(url);
  const wrapper = new THREE.Group();
  wrapper.add(gltf.scene);
  wrapper.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(gltf.scene);
  const center = box.getCenter(new THREE.Vector3());
  gltf.scene.position.set(-center.x, -center.y, -center.z);
  configureShadows(wrapper);
  return wrapper;
}
