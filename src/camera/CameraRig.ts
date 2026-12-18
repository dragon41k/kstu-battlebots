import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ArenaConfig, getArenaConfig } from '../arena/KstuArena';
import { CameraMode } from '../types';

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private mode: CameraMode = 'booth1';
  private cornerIndex = 0;
  private smoothTarget = new THREE.Vector3(0, 0.2, 0);
  private arena: ArenaConfig = getArenaConfig('expanded_obstacles');

  constructor(domElement: HTMLElement) {
    this.camera = new THREE.PerspectiveCamera(54, window.innerWidth / window.innerHeight, 0.1, 140);
    this.camera.position.set(0, 2.5, -this.arena.boothZ);

    this.controls = new OrbitControls(this.camera, domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxDistance = 32;
    this.controls.minDistance = 1.5;
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.enabled = false;
  }

  setArenaConfig(config: ArenaConfig): void {
    this.arena = config;
    this.setMode(this.mode);
  }

  private getCornerPositions(): THREE.Vector3[] {
    const c = this.arena.halfSize - 0.35;
    const y = this.arena.height - 0.35;
    return [
      new THREE.Vector3(-c, y, -c),
      new THREE.Vector3(c, y, -c),
      new THREE.Vector3(c, y, c),
      new THREE.Vector3(-c, y, c),
    ];
  }

  getMode(): CameraMode {
    return this.mode;
  }

  setMode(next: CameraMode): void {
    if (next === 'corner' && this.mode === 'corner') {
      this.cornerIndex = (this.cornerIndex + 1) % 4;
    }
    this.mode = next;
    this.controls.enabled = next === 'free';

    const boothY = this.arena.halfSize >= 8 ? 3.4 : this.arena.hasObstacles ? 2.75 : 2.25;
    if (next === 'booth1') {
      this.camera.position.set(0, boothY, -this.arena.boothZ);
    } else if (next === 'booth2') {
      this.camera.position.set(0, boothY, this.arena.boothZ);
    } else if (next === 'overhead') {
      this.camera.position.set(0, this.arena.overheadY, 0.01);
    } else if (next === 'corner') {
      this.camera.position.copy(this.getCornerPositions()[this.cornerIndex]);
    } else if (next === 'free') {
      this.controls.target.set(0, 0.3, 0);
      const dist = this.arena.halfSize + 1.4;
      this.camera.position.set(dist * 0.85, dist * 0.8, dist);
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
      const maxXZ = this.arena.halfSize - 0.15;
      const desiredPos = playerPos
        .clone()
        .sub(flatFwd.multiplyScalar(2.35))
        .add(new THREE.Vector3(0, 1.35, 0));
      desiredPos.x = THREE.MathUtils.clamp(desiredPos.x, -maxXZ, maxXZ);
      desiredPos.z = THREE.MathUtils.clamp(desiredPos.z, -maxXZ, maxXZ);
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
