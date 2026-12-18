import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { RobotSpec } from '../types';
import { KSTU_MAX_DIM_XZ, KSTU_MAX_DIM_Y } from './RobotCatalog';

export interface LoadedRobotModel {
  root: THREE.Group;
  wheels: THREE.Object3D[];
  leftWheels: THREE.Object3D[];
  rightWheels: THREE.Object3D[];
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
    } else if (spec.weaponType === 'flipper' || spec.weaponType === 'wedge' || spec.weaponType === 'lifter' || spec.weaponType === 'lifter_spinner') {
      pivotWorld = new THREE.Vector3(centerWorld.x, box.min.y + 0.02, box.max.z - 0.04);
    } else if (spec.weaponType === 'hammer' || spec.weaponType === 'hammersaw' || spec.weaponType === 'crusher') {
      pivotWorld = new THREE.Vector3(centerWorld.x, box.min.y + 0.03, box.max.z - 0.04);
    } else {
      pivotWorld = centerWorld;
    }
    weaponNode = wrapNodeInPivot(target, sceneRoot, 'weapon_pivot', pivotWorld);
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

  return {
    root,
    wheels,
    leftWheels,
    rightWheels,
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
