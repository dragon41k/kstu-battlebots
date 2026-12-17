import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { RobotSpec } from '../types';
import { KSTU_MAX_DIM_XZ, KSTU_MAX_DIM_Y } from './RobotCatalog';

export interface LoadedRobotModel {
  root: THREE.Group;
  wheels: THREE.Object3D[];
  weaponNode: THREE.Object3D | null;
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
  weaponNode: THREE.Object3D | null;
  beaconMaterials: THREE.MeshStandardMaterial[];
} {
  sceneRoot.updateMatrixWorld(true);
  const rawWheels: THREE.Object3D[] = [];
  let weaponTarget: THREE.Object3D | null = null;
  const beaconMaterials: THREE.MeshStandardMaterial[] = [];

  const hasWheelAncestor = (node: THREE.Object3D): boolean => {
    let p = node.parent;
    while (p && p !== sceneRoot) {
      if (p.name.toLowerCase().startsWith('wheel')) return true;
      p = p.parent;
    }
    return false;
  };

  sceneRoot.traverse((node) => {
    const name = node.name.toLowerCase();
    if ((name.startsWith('wheel_') || /^wheel\d/.test(name)) && !hasWheelAncestor(node)) {
      rawWheels.push(node);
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
  const wheels: THREE.Object3D[] = rawWheels.map((wheel) => {
    const box = new THREE.Box3().setFromObject(wheel);
    const centerWorld = box.getCenter(new THREE.Vector3());
    return wrapNodeInPivot(wheel, sceneRoot, `${wheel.name}_pivot`, centerWorld);
  });

  // Wrap weaponNode in a pivot positioned at its bounding-box center (for spinners)
  // or rear hinge (for flippers/wedges) so local rotation spins in place.
  let weaponNode: THREE.Object3D | null = null;
  if (weaponTarget) {
    const target = weaponTarget as THREE.Object3D;
    const box = new THREE.Box3().setFromObject(target);
    const centerWorld = box.getCenter(new THREE.Vector3());
    let pivotWorld: THREE.Vector3;
    if (spec.weaponType === 'flipper' || spec.weaponType === 'wedge' || spec.weaponType === 'lifter') {
      pivotWorld = new THREE.Vector3(centerWorld.x, box.min.y + 0.02, box.min.z + 0.04);
    } else if (spec.weaponType === 'hammer' || spec.weaponType === 'hammersaw' || spec.weaponType === 'crusher') {
      pivotWorld = new THREE.Vector3(centerWorld.x, box.min.y + 0.03, box.min.z + 0.03);
    } else if (target.position.lengthSq() > 1e-4) {
      // Models like Bite Force & Minotaur place the Weapon node origin directly at the shaft axle
      pivotWorld = target.getWorldPosition(new THREE.Vector3());
    } else {
      pivotWorld = centerWorld;
    }
    weaponNode = wrapNodeInPivot(target, sceneRoot, 'weapon_pivot', pivotWorld);
  }

  return { wheels, weaponNode, beaconMaterials };
}

function normalizeModelToSpec(model: THREE.Object3D, spec: RobotSpec, rotateZupToYup: boolean): THREE.Group {
  const wrapper = new THREE.Group();
  const container = new THREE.Group();
  container.add(model);

  if (rotateZupToYup) {
    // Sculta exports Z-up with +Y forward; Three.js is Y-up with +Z forward.
    // Wait: GLTF exporter in Sculta already converts Z-up -> Y-up per glTF spec,
    // whereas raw STL from CAD is often Z-up.
    model.rotation.x = -Math.PI / 2;
  }

  container.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(container);
  const rawSize = rawBox.getSize(new THREE.Vector3());

  const targetW = Math.min(spec.dimensions.width, KSTU_MAX_DIM_XZ);
  const targetL = Math.min(spec.dimensions.length, KSTU_MAX_DIM_XZ);
  const targetH = Math.min(spec.dimensions.height, KSTU_MAX_DIM_Y);

  const sx = rawSize.x > 1e-4 ? targetW / rawSize.x : 1;
  const sz = rawSize.z > 1e-4 ? targetL / rawSize.z : 1;
  const sy = rawSize.y > 1e-4 ? targetH / rawSize.y : 1;
  const uniformScale = Math.min(sx, sy, sz);
  // If dimensions match within 15%, preserve true CAD proportions (scale=1); otherwise fit cleanly
  const maxRatio = Math.max(sx, sy, sz) / Math.max(0.001, Math.min(sx, sy, sz));
  const finalScale = maxRatio > 1.35 || rawSize.x > KSTU_MAX_DIM_XZ || rawSize.z > KSTU_MAX_DIM_XZ ? uniformScale : 1;

  container.scale.setScalar(finalScale);
  container.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(container);
  const center = scaledBox.getCenter(new THREE.Vector3());
  container.position.set(-center.x, -center.y, -center.z);

  wrapper.add(container);
  wrapper.updateMatrixWorld(true);
  configureShadows(wrapper);
  return wrapper;
}

export async function loadRobotModelFromUrl(url: string, spec: RobotSpec): Promise<LoadedRobotModel> {
  const gltf = await gltfLoader.loadAsync(url);
  const root = normalizeModelToSpec(gltf.scene, spec, false);
  root.updateMatrixWorld(true);
  const { wheels, weaponNode, beaconMaterials } = collectAnimatedParts(gltf.scene, spec);

  // Sculta exports +Y forward -> in Three.js Y-up, +Y becomes -Z (forward = -Z or +Z depending on exporter).
  // Normalize forward to +Z in simulator body frame by checking weapon Z position.
  if (weaponNode) {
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
    weaponNode,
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
    const root = normalizeModelToSpec(mesh, spec, true);
    return {
      root,
      wheels: [],
      weaponNode: null,
      beaconMaterials: [],
      weaponSpinAxis: spec.weaponType === 'horiz_spinner' ? 'y' : 'x',
      weaponPivotOffsetZ: spec.dimensions.length * 0.45,
    };
  }

  if (ext === 'glb' || ext === 'gltf') {
    const objectUrl = URL.createObjectURL(file);
    try {
      return await loadRobotModelFromUrl(objectUrl, spec);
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
