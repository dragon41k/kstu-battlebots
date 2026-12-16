import * as THREE from 'three';
import { PhysicsRobot } from '../physics/PhysicsWorld';
import { ControlInput } from '../types';

export class BotAI {
  private backOffTimer = 0;

  computeInput(
    self: PhysicsRobot,
    opponents: PhysicsRobot[],
    pinSec: number,
    dt: number,
  ): ControlInput {
    const alive = opponents.filter((o) => o.id !== self.id && o.hp > 0);
    if (alive.length === 0 || self.hp <= 0) {
      return { throttle: 0, steer: 0, weapon: 0, invertDrive: false, failsafe: false };
    }

    const pSelf = self.body.translation();
    const posSelf = new THREE.Vector3(pSelf.x, 0, pSelf.z);

    // Pick closest active opponent
    let target = alive[0];
    let bestDist = Infinity;
    for (const cand of alive) {
      const pC = cand.body.translation();
      const d = posSelf.distanceTo(new THREE.Vector3(pC.x, 0, pC.z));
      if (d < bestDist) {
        bestDist = d;
        target = cand;
      }
    }

    // Obey KSTU Rule 7.2: release opponent before hitting 10s pin limit
    if (pinSec > 6.8 && this.backOffTimer <= 0) {
      this.backOffTimer = 1.6;
    }

    const pTarget = target.body.translation();
    const qSelf = self.body.rotation();

    const posTarget = new THREE.Vector3(pTarget.x, 0, pTarget.z);
    const quat = new THREE.Quaternion(qSelf.x, qSelf.y, qSelf.z, qSelf.w);
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
    forward.y = 0;
    forward.normalize();

    const toTarget = posTarget.clone().sub(posSelf);
    const dist = toTarget.length();
    const dirToTarget = dist > 0.01 ? toTarget.clone().normalize() : forward.clone();

    const crossY = forward.x * dirToTarget.z - forward.z * dirToTarget.x;
    const dot = THREE.MathUtils.clamp(forward.dot(dirToTarget), -1, 1);
    const angleErr = Math.atan2(crossY, dot);

    if (this.backOffTimer > 0) {
      this.backOffTimer -= dt;
      return {
        throttle: -0.85,
        steer: angleErr > 0 ? -0.4 : 0.4,
        weapon: self.spec.weaponType === 'vert_spinner' || self.spec.weaponType === 'horiz_spinner' ? 1 : 0,
        invertDrive: false,
        failsafe: false,
      };
    }

    let weapon = 0;
    if (self.spec.weaponType === 'vert_spinner' || self.spec.weaponType === 'horiz_spinner') {
      weapon = 1.0;
    } else if (dist < 1.05 && Math.abs(angleErr) < 0.45) {
      weapon = 1.0;
    }

    const needsSpinUp =
      (self.spec.weaponType === 'vert_spinner' || self.spec.weaponType === 'horiz_spinner') &&
      self.weaponRpm < self.spec.weaponMaxRpm * 0.45 &&
      dist > 2.2;

    const steer = THREE.MathUtils.clamp(-angleErr * 1.4, -1, 1);
    let throttle = 0.88;
    if (Math.abs(angleErr) > 1.1) {
      throttle = 0.2;
    } else if (needsSpinUp) {
      throttle = 0.35;
    }

    return {
      throttle,
      steer,
      weapon,
      invertDrive: false,
      failsafe: false,
    };
  }
}
