import * as THREE from 'three';
import { ArenaPillarSpec } from '../arena/KstuArena';
import { PhysicsRobot } from '../physics/PhysicsWorld';
import { ControlInput, getSlotTeam } from '../types';

export class BotAI {
  private backOffTimer = 0;
  private flippedSec = 0;

  computeInput(
    self: PhysicsRobot,
    opponents: PhysicsRobot[],
    pinSec: number,
    dt: number,
    pillars: ArenaPillarSpec[] = [],
    teamMode = false,
  ): ControlInput {
    const alive = opponents.filter(
      (o) => o.id !== self.id && o.hp > 0 && (!teamMode || getSlotTeam(o.id) !== getSlotTeam(self.id)),
    );
    if (alive.length === 0 || self.hp <= 0) {
      return { throttle: 0, steer: 0, weapon: 0, invertDrive: false, failsafe: false, selfRight: false };
    }

    const qSelf = self.body.rotation();
    const quat = new THREE.Quaternion(qSelf.x, qSelf.y, qSelf.z, qSelf.w);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
    let selfRight = false;
    if (!self.spec.invertible && up.y < 0.45) {
      this.flippedSec += dt;
      if (this.flippedSec > 1.5) {
        selfRight = true;
        this.flippedSec = 0;
      }
    } else {
      this.flippedSec = Math.max(0, this.flippedSec - dt * 2);
    }

    const pSelf = self.body.translation();
    const posSelf = new THREE.Vector3(pSelf.x, 0, pSelf.z);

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

    if (pinSec > 6.8 && this.backOffTimer <= 0) {
      this.backOffTimer = 1.6;
    }

    const pTarget = target.body.translation();
    const posTarget = new THREE.Vector3(pTarget.x, 0, pTarget.z);
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
    forward.y = 0;
    forward.normalize();

    const toTarget = posTarget.clone().sub(posSelf);
    const dist = toTarget.length();
    const desiredDir = dist > 0.01 ? toTarget.clone().normalize() : forward.clone();

    // Gentle pillar avoidance so AI navigates smoothly around 12x12m obstacles
    for (const pil of pillars) {
      const away = new THREE.Vector3(posSelf.x - pil.x, 0, posSelf.z - pil.z);
      const d = away.length();
      if (d < pil.radius + 0.9 && d > 0.01) {
        away.normalize();
        desiredDir.addScaledVector(away, 1.35);
      }
    }
    desiredDir.normalize();

    const crossY = forward.x * desiredDir.z - forward.z * desiredDir.x;
    const dot = THREE.MathUtils.clamp(forward.dot(desiredDir), -1, 1);
    const angleErr = Math.atan2(crossY, dot);

    if (this.backOffTimer > 0) {
      this.backOffTimer -= dt;
      return {
        throttle: -0.85,
        steer: angleErr > 0 ? -0.4 : 0.4,
        weapon: self.spec.weaponType === 'vert_spinner' || self.spec.weaponType === 'horiz_spinner' ? 1 : 0,
        invertDrive: false,
        failsafe: false,
        selfRight,
      };
    }

    let weapon = 0;
    if (
      self.spec.weaponType === 'vert_spinner' ||
      self.spec.weaponType === 'horiz_spinner'
    ) {
      weapon = 1.0;
    } else if (self.spec.weaponType === 'flamethrower') {
      if (dist < 1.9 && Math.abs(angleErr) < 0.5) weapon = 1.0;
    } else if (self.spec.weaponType === 'dash_ram') {
      if (dist > 1.0 && dist < 3.2 && Math.abs(angleErr) < 0.35) weapon = 1.0;
    } else if (self.spec.weaponType === 'lifter_spinner' || self.spec.weaponType === 'punch_drum') {
      if (dist < 1.3 && Math.abs(angleErr) < 0.48) weapon = 1.0;
    } else if (dist < 1.25 && Math.abs(angleErr) < 0.48) {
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
      selfRight,
    };
  }
}
