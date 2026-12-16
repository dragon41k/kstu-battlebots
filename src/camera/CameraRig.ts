import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CameraMode } from '../types';

const CORNER_POSITIONS = [
  new THREE.Vector3(-3.65, 3.65, -3.65),
  new THREE.Vector3(3.65, 3.65, -3.65),
  new THREE.Vector3(3.65, 3.65, 3.65),
  new THREE.Vector3(-3.65, 3.65, 3.65),
];

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private mode: CameraMode = 'booth1';
  private cornerIndex = 0;
  private smoothTarget = new THREE.Vector3(0, 0.2, 0);

  constructor(domElement: HTMLElement) {
    this.camera = new THREE.PerspectiveCamera(54, window.innerWidth / window.innerHeight, 0.1, 80);
    this.camera.position.set(0, 2.35, -5.85);

    this.controls = new OrbitControls(this.camera, domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxDistance = 18;
    this.controls.minDistance = 1.5;
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.enabled = false;
  }

  getMode(): CameraMode {
    return this.mode;
  }

  setMode(next: CameraMode): void {
    if (next === 'corner' && this.mode === 'corner') {
      this.cornerIndex = (this.cornerIndex + 1) % CORNER_POSITIONS.length;
    }
    this.mode = next;
    this.controls.enabled = next === 'free';

    if (next === 'booth1') {
      this.camera.position.set(0, 2.25, -5.85);
    } else if (next === 'booth2') {
      this.camera.position.set(0, 2.25, 5.85);
    } else if (next === 'overhead') {
      this.camera.position.set(0, 7.6, 0.01);
    } else if (next === 'corner') {
      this.camera.position.copy(CORNER_POSITIONS[this.cornerIndex]);
    } else if (next === 'free') {
      this.controls.target.set(0, 0.3, 0);
      this.camera.position.set(4.8, 4.4, 5.4);
      this.controls.update();
    }
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  update(playerPos: THREE.Vector3, playerForward: THREE.Vector3, dt: number): void {
    const lerpAlpha = 1 - Math.exp(-dt * 8);

    if (this.mode === 'booth1' || this.mode === 'booth2') {
      // Operator standing behind 12mm polycarbonate screen looking at arena & robot
      this.smoothTarget.lerp(new THREE.Vector3(playerPos.x * 0.45, 0.25, playerPos.z * 0.45), lerpAlpha);
      this.camera.lookAt(this.smoothTarget);
      return;
    }

    if (this.mode === 'overhead') {
      this.camera.lookAt(0, 0, 0);
      return;
    }

    if (this.mode === 'corner') {
      this.smoothTarget.lerp(new THREE.Vector3(playerPos.x * 0.35, 0.2, playerPos.z * 0.35), lerpAlpha);
      this.camera.lookAt(this.smoothTarget);
      return;
    }

    if (this.mode === 'chase') {
      const flatFwd = new THREE.Vector3(playerForward.x, 0, playerForward.z);
      if (flatFwd.lengthSq() < 0.01) flatFwd.set(0, 0, 1);
      flatFwd.normalize();
      const desiredPos = playerPos
        .clone()
        .sub(flatFwd.multiplyScalar(2.35))
        .add(new THREE.Vector3(0, 1.35, 0));
      desiredPos.x = THREE.MathUtils.clamp(desiredPos.x, -3.85, 3.85);
      desiredPos.z = THREE.MathUtils.clamp(desiredPos.z, -3.85, 3.85);
      this.camera.position.lerp(desiredPos, lerpAlpha);
      this.smoothTarget.lerp(playerPos.clone().add(new THREE.Vector3(0, 0.25, 0)), lerpAlpha);
      this.camera.lookAt(this.smoothTarget);
      return;
    }

    if (this.mode === 'free') {
      this.controls.update();
    }
  }
}
