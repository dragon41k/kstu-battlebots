import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { ARENA_HALF_SIZE, ARENA_HEIGHT } from '../arena/KstuArena';
import { computeWeaponEnergyJ } from '../robot/RobotCatalog';
import { ControlInput, RobotSpec, TransformSnapshot } from '../types';

export interface ImpactEvent {
  position: THREE.Vector3;
  energyJ: number;
  attacker: 'red' | 'blue' | 'wall';
  defender: 'red' | 'blue' | 'prop' | 'wall';
}

export interface PhysicsRobot {
  id: 'red' | 'blue';
  spec: RobotSpec;
  body: RAPIER.RigidBody;
  colliderHandle: number;
  weaponRpm: number;
  weaponAngleRad: number;
  weaponLiftRad: number;
  flipperCooldownSec: number;
  wheelAngleRad: number;
  hp: number;
  inverted: boolean;
  failsafe: boolean;
  failsafeTimerSec: number;
  damageDealt: number;
  aggressionHits: number;
  lastHitAtSec: number;
}

export interface PhysicsProp {
  kind: 'cone' | 'dummy';
  body: RAPIER.RigidBody;
  colliderHandle: number;
  mesh: THREE.Object3D;
  spawnPos: THREE.Vector3;
}

export class PhysicsWorld {
  private world!: RAPIER.World;
  private eventQueue!: RAPIER.EventQueue;
  private robots = new Map<'red' | 'blue', PhysicsRobot>();
  private colliderToEntity = new Map<number, { kind: 'robot'; id: 'red' | 'blue' } | { kind: 'prop'; index: number } | { kind: 'wall' }>();
  private props: PhysicsProp[] = [];
  private elapsedSec = 0;

  async init(): Promise<void> {
    await RAPIER.init();
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.eventQueue = new RAPIER.EventQueue(true);
    this.buildArenaColliders();
  }

  private buildArenaColliders(): void {
    const addStaticBox = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, isWall: boolean) => {
      const rb = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz));
      const colDesc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
        .setFriction(isWall ? 0.25 : 0.72)
        .setRestitution(isWall ? 0.35 : 0.08);
      if (isWall) {
        colDesc.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
      }
      const col = this.world.createCollider(colDesc, rb);
      if (isWall) {
        this.colliderToEntity.set(col.handle, { kind: 'wall' });
      }
    };

    // Steel floor (top at Y = 0)
    addStaticBox(0, -0.25, 0, ARENA_HALF_SIZE + 0.5, 0.25, ARENA_HALF_SIZE + 0.5, false);
    // Ceiling
    addStaticBox(0, ARENA_HEIGHT + 0.2, 0, ARENA_HALF_SIZE + 0.5, 0.2, ARENA_HALF_SIZE + 0.5, false);

    // 4 Polycarbonate + Kickplate walls
    const wallH = ARENA_HEIGHT / 2;
    addStaticBox(0, wallH, -ARENA_HALF_SIZE - 0.15, ARENA_HALF_SIZE + 0.3, wallH, 0.15, true);
    addStaticBox(0, wallH, ARENA_HALF_SIZE + 0.15, ARENA_HALF_SIZE + 0.3, wallH, 0.15, true);
    addStaticBox(-ARENA_HALF_SIZE - 0.15, wallH, 0, 0.15, wallH, ARENA_HALF_SIZE + 0.3, true);
    addStaticBox(ARENA_HALF_SIZE + 0.15, wallH, 0, 0.15, wallH, ARENA_HALF_SIZE + 0.3, true);
  }

  clearRobots(): void {
    for (const r of this.robots.values()) {
      this.colliderToEntity.delete(r.colliderHandle);
      this.world.removeRigidBody(r.body);
    }
    this.robots.clear();
  }

  clearProps(scene?: THREE.Scene): void {
    for (const p of this.props) {
      this.colliderToEntity.delete(p.colliderHandle);
      this.world.removeRigidBody(p.body);
      if (scene) {
        scene.remove(p.mesh);
      }
    }
    this.props = [];
  }

  spawnRobot(id: 'red' | 'blue', spec: RobotSpec, pos: THREE.Vector3, yawRad: number): PhysicsRobot {
    const existing = this.robots.get(id);
    if (existing) {
      this.colliderToEntity.delete(existing.colliderHandle);
      this.world.removeRigidBody(existing.body);
    }

    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
    const rbDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinearDamping(0.35)
      .setAngularDamping(1.4)
      .setCanSleep(false);

    const body = this.world.createRigidBody(rbDesc);

    const hx = spec.dimensions.width * 0.48;
    const hy = spec.dimensions.height * 0.48;
    const hz = spec.dimensions.length * 0.48;

    const colDesc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setMass(spec.massKg)
      .setFriction(0.68)
      .setRestitution(0.18)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);

    const collider = this.world.createCollider(colDesc, body);
    this.colliderToEntity.set(collider.handle, { kind: 'robot', id });

    const robot: PhysicsRobot = {
      id,
      spec,
      body,
      colliderHandle: collider.handle,
      weaponRpm: 0,
      weaponAngleRad: 0,
      weaponLiftRad: 0,
      flipperCooldownSec: 0,
      wheelAngleRad: 0,
      hp: spec.maxHp,
      inverted: false,
      failsafe: false,
      failsafeTimerSec: 0,
      damageDealt: 0,
      aggressionHits: 0,
      lastHitAtSec: -10,
    };
    this.robots.set(id, robot);
    return robot;
  }

  spawnProp(kind: 'cone' | 'dummy', mesh: THREE.Object3D, pos: THREE.Vector3): PhysicsProp {
    const isDummy = kind === 'dummy';
    const rbDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .setLinearDamping(0.55)
      .setAngularDamping(0.9);
    const body = this.world.createRigidBody(rbDesc);

    const colDesc = isDummy
      ? RAPIER.ColliderDesc.cuboid(0.3, 0.18, 0.3).setMass(54.0).setFriction(0.65).setRestitution(0.2)
      : RAPIER.ColliderDesc.cylinder(0.175, 0.11).setMass(1.8).setFriction(0.55).setRestitution(0.25);

    colDesc.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
    const collider = this.world.createCollider(colDesc, body);
    const index = this.props.length;
    this.colliderToEntity.set(collider.handle, { kind: 'prop', index });

    const prop: PhysicsProp = {
      kind,
      body,
      colliderHandle: collider.handle,
      mesh,
      spawnPos: pos.clone(),
    };
    this.props.push(prop);
    return prop;
  }

  resetProps(): void {
    for (const p of this.props) {
      p.body.setTranslation({ x: p.spawnPos.x, y: p.spawnPos.y, z: p.spawnPos.z }, true);
      p.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      p.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
  }

  getRobot(id: 'red' | 'blue'): PhysicsRobot | undefined {
    return this.robots.get(id);
  }

  getAllProps(): PhysicsProp[] {
    return this.props;
  }

  step(
    dt: number,
    inputs: { red?: ControlInput; blue?: ControlInput },
    weaponAllowed: boolean,
    driveAllowed: boolean,
  ): ImpactEvent[] {
    this.elapsedSec += dt;

    for (const [id, robot] of this.robots.entries()) {
      const input = inputs[id];
      this.applyRobotControls(robot, input, dt, weaponAllowed, driveAllowed);
    }

    this.world.timestep = dt;
    this.world.step(this.eventQueue);

    const impacts: ImpactEvent[] = [];
    this.eventQueue.drainCollisionEvents((h1, h2, started) => {
      if (!started) return;
      const e1 = this.colliderToEntity.get(h1);
      const e2 = this.colliderToEntity.get(h2);
      if (!e1 || !e2) return;

      if (e1.kind === 'robot' && e2.kind === 'robot') {
        const impact = this.resolveRobotVsRobot(e1.id, e2.id);
        if (impact) impacts.push(impact);
      } else if (e1.kind === 'robot' && e2.kind === 'prop') {
        const impact = this.resolveRobotVsProp(e1.id, e2.index);
        if (impact) impacts.push(impact);
      } else if (e2.kind === 'robot' && e1.kind === 'prop') {
        const impact = this.resolveRobotVsProp(e2.id, e1.index);
        if (impact) impacts.push(impact);
      } else if (e1.kind === 'robot' && e2.kind === 'wall') {
        const impact = this.resolveRobotVsWall(e1.id);
        if (impact) impacts.push(impact);
      } else if (e2.kind === 'robot' && e1.kind === 'wall') {
        const impact = this.resolveRobotVsWall(e2.id);
        if (impact) impacts.push(impact);
      }
    });

    // Sync prop meshes
    for (const p of this.props) {
      const t = p.body.translation();
      const r = p.body.rotation();
      p.mesh.position.set(t.x, t.y - (p.kind === 'dummy' ? 0.18 : 0.175), t.z);
      p.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }

    return impacts;
  }

  private applyRobotControls(
    robot: PhysicsRobot,
    input: ControlInput | undefined,
    dt: number,
    weaponAllowed: boolean,
    driveAllowed: boolean,
  ): void {
    const rot = robot.body.rotation();
    const quat = new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
    robot.inverted = up.y < 0;

    // Failsafe handling per KSTU Rule 3.1 / 5.4 (cut within <= 1.0 s, no auto-restart)
    const activeFailsafe = !input || input.failsafe;
    robot.failsafe = activeFailsafe;

    const lv = robot.body.linvel();
    const av = robot.body.angvel();
    const pos = robot.body.translation();

    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(quat);

    const grounded = pos.y < robot.spec.dimensions.height * 0.85 && Math.abs(up.y) > 0.35;

    if (grounded && driveAllowed && !activeFailsafe && input && robot.hp > 0) {
      const invSign = input.invertDrive ? -1 : 1;
      const throttle = THREE.MathUtils.clamp(input.throttle, -1, 1) * invSign;
      const steer = THREE.MathUtils.clamp(input.steer, -1, 1);

      const velVec = new THREE.Vector3(lv.x, 0, lv.z);
      const fwdSpeed = velVec.dot(forward);
      const latSpeed = velVec.dot(right);

      // Drive force along forward axis with speed cap
      const desiredSpeed = throttle * robot.spec.maxSpeedMps;
      const speedErr = desiredSpeed - fwdSpeed;
      const maxAccelForce = robot.spec.driveForceN;
      const driveForceMag = THREE.MathUtils.clamp(speedErr * 160, -maxAccelForce, maxAccelForce);
      const driveImpulse = forward.clone().multiplyScalar(driveForceMag * dt);
      robot.body.applyImpulse({ x: driveImpulse.x, y: 0, z: driveImpulse.z }, true);

      // Tire lateral grip on 10mm steel floor (allows slight realistic drift at high speed)
      const lateralGripForce = -latSpeed * robot.spec.massKg * 8.5;
      const latImpulse = right.clone().multiplyScalar(lateralGripForce * dt);
      robot.body.applyImpulse({ x: latImpulse.x, y: 0, z: latImpulse.z }, true);

      // Yaw steering torque (scales cleanly whether upright or inverted)
      const desiredYawRate = -steer * 5.2;
      const yawErr = desiredYawRate - av.y;
      const yawTorque = THREE.MathUtils.clamp(yawErr * 32, -robot.spec.turnTorqueNm, robot.spec.turnTorqueNm);
      robot.body.applyTorqueImpulse({ x: 0, y: yawTorque * dt, z: 0 }, true);

      // Wheel rotation visual update
      robot.wheelAngleRad += (fwdSpeed / 0.075) * dt;
    }

    // Weapon state update
    if (robot.flipperCooldownSec > 0) {
      robot.flipperCooldownSec = Math.max(0, robot.flipperCooldownSec - dt);
    }

    if (robot.spec.weaponType === 'vert_spinner' || robot.spec.weaponType === 'horiz_spinner') {
      const targetPower = weaponAllowed && !activeFailsafe && input && robot.hp > 0 ? THREE.MathUtils.clamp(input.weapon, 0, 1) : 0;
      const targetRpm = targetPower * robot.spec.weaponMaxRpm;

      if (targetRpm > robot.weaponRpm) {
        const spinRate = robot.spec.weaponMaxRpm / Math.max(0.5, robot.spec.weaponSpinUpSec);
        robot.weaponRpm = Math.min(targetRpm, robot.weaponRpm + spinRate * dt);
      } else {
        const coastRate = robot.spec.weaponMaxRpm / Math.max(1.0, robot.spec.weaponCoastDownSec);
        robot.weaponRpm = Math.max(targetRpm, robot.weaponRpm - coastRate * dt);
      }

      const omega = (robot.weaponRpm * Math.PI * 2) / 60;
      robot.weaponAngleRad = (robot.weaponAngleRad + omega * dt) % (Math.PI * 2);

      // Gyroscopic precession feel on vertical spinner when turning sharply
      if (robot.spec.weaponType === 'vert_spinner' && robot.weaponRpm > 800 && Math.abs(av.y) > 0.4) {
        const gyroRoll = av.y * (robot.weaponRpm / robot.spec.weaponMaxRpm) * 18 * dt;
        const rollTorque = forward.clone().multiplyScalar(gyroRoll);
        robot.body.applyTorqueImpulse({ x: rollTorque.x, y: 0, z: rollTorque.z }, true);
      }
    } else {
      // Flipper / lifter actuation
      const triggered = weaponAllowed && !activeFailsafe && input && robot.hp > 0 && input.weapon > 0.5;
      if (triggered && robot.flipperCooldownSec <= 0) {
        robot.weaponLiftRad = 0.85;
        robot.flipperCooldownSec = 1.15;
        this.tryFlipperStrike(robot);
      } else {
        robot.weaponLiftRad = Math.max(0, robot.weaponLiftRad - dt * 2.4);
      }
    }
  }

  private tryFlipperStrike(attacker: PhysicsRobot): void {
    const pA = attacker.body.translation();
    const qA = attacker.body.rotation();
    const quatA = new THREE.Quaternion(qA.x, qA.y, qA.z, qA.w);
    const fwdA = new THREE.Vector3(0, 0, 1).applyQuaternion(quatA);
    const posA = new THREE.Vector3(pA.x, pA.y, pA.z);

    // Check opponent
    const targetId = attacker.id === 'red' ? 'blue' : 'red';
    const target = this.robots.get(targetId);
    if (target) {
      const pB = target.body.translation();
      const posB = new THREE.Vector3(pB.x, pB.y, pB.z);
      const delta = posB.clone().sub(posA);
      const dist = delta.length();
      if (dist < 1.15 && delta.normalize().dot(fwdA) > 0.35) {
        const impulse = attacker.spec.flipperImpulseNs;
        target.body.applyImpulse({ x: fwdA.x * impulse * 0.45, y: impulse, z: fwdA.z * impulse * 0.45 }, true);
        target.body.applyTorqueImpulse(
          {
            x: (Math.random() - 0.5) * impulse * 0.25,
            y: 0,
            z: (Math.random() - 0.5) * impulse * 0.25,
          },
          true,
        );
        const dmg = attacker.spec.weaponType === 'flipper' ? 7 : 3;
        target.hp = Math.max(0, target.hp - dmg);
        attacker.damageDealt += dmg;
        attacker.aggressionHits += 1;
      }
    }

    // Also allow flipping training dummy in front
    for (const prop of this.props) {
      const pP = prop.body.translation();
      const delta = new THREE.Vector3(pP.x, pP.y, pP.z).sub(posA);
      if (delta.length() < 1.15 && delta.normalize().dot(fwdA) > 0.35) {
        const impulse = attacker.spec.flipperImpulseNs;
        prop.body.applyImpulse({ x: fwdA.x * impulse * 0.35, y: impulse * 0.85, z: fwdA.z * impulse * 0.35 }, true);
      }
    }
  }

  private resolveRobotVsRobot(idA: 'red' | 'blue', idB: 'red' | 'blue'): ImpactEvent | null {
    const a = this.robots.get(idA);
    const b = this.robots.get(idB);
    if (!a || !b) return null;

    if (this.elapsedSec - a.lastHitAtSec < 0.14 && this.elapsedSec - b.lastHitAtSec < 0.14) {
      return null;
    }

    const pA = a.body.translation();
    const pB = b.body.translation();
    const vA = a.body.linvel();
    const vB = b.body.linvel();
    const posA = new THREE.Vector3(pA.x, pA.y, pA.z);
    const posB = new THREE.Vector3(pB.x, pB.y, pB.z);
    const mid = posA.clone().add(posB).multiplyScalar(0.5);

    const dirAtoB = posB.clone().sub(posA).normalize();
    const qA = new THREE.Quaternion(a.body.rotation().x, a.body.rotation().y, a.body.rotation().z, a.body.rotation().w);
    const qB = new THREE.Quaternion(b.body.rotation().x, b.body.rotation().y, b.body.rotation().z, b.body.rotation().w);
    const fwdA = new THREE.Vector3(0, 0, 1).applyQuaternion(qA);
    const fwdB = new THREE.Vector3(0, 0, 1).applyQuaternion(qB);

    const aFrontHit = fwdA.dot(dirAtoB) > 0.32;
    const bFrontHit = fwdB.dot(dirAtoB.clone().negate()) > 0.32;

    const eA = aFrontHit ? computeWeaponEnergyJ(a.spec.weaponInertiaKgM2, a.weaponRpm) : 0;
    const eB = bFrontHit ? computeWeaponEnergyJ(b.spec.weaponInertiaKgM2, b.weaponRpm) : 0;

    let strongestEvent: ImpactEvent | null = null;

    const applySpinnerStrike = (attacker: PhysicsRobot, defender: PhysicsRobot, energyJ: number, dir: THREE.Vector3) => {
      if (energyJ < 250) return;
      attacker.lastHitAtSec = this.elapsedSec;
      const ratio = Math.min(1, energyJ / 10_000);
      const launchUp = attacker.spec.weaponType === 'vert_spinner' ? 280 * ratio : 95 * ratio;
      const pushAway = 320 * ratio;

      defender.body.applyImpulse({ x: dir.x * pushAway, y: launchUp, z: dir.z * pushAway }, true);
      defender.body.applyTorqueImpulse(
        {
          x: (Math.random() - 0.5) * 85 * ratio,
          y: (attacker.spec.weaponType === 'horiz_spinner' ? 110 : 30) * ratio,
          z: (Math.random() - 0.5) * 85 * ratio,
        },
        true,
      );
      attacker.body.applyImpulse({ x: -dir.x * pushAway * 0.35, y: 20 * ratio, z: -dir.z * pushAway * 0.35 }, true);

      // Weapon loses ~35% RPM on a heavy bite
      attacker.weaponRpm *= 0.65;

      const dmg = Math.round(4 + ratio * 18);
      defender.hp = Math.max(0, defender.hp - dmg);
      attacker.damageDealt += dmg;
      attacker.aggressionHits += 1;

      strongestEvent = {
        position: mid,
        energyJ,
        attacker: attacker.id,
        defender: defender.id,
      };
    };

    if (eA >= eB && eA > 250) {
      applySpinnerStrike(a, b, eA, dirAtoB);
    } else if (eB > 250) {
      applySpinnerStrike(b, a, eB, dirAtoB.clone().negate());
    } else {
      // Kinetic ram impact
      const relSpeed = new THREE.Vector3(vA.x - vB.x, 0, vA.z - vB.z).length();
      if (relSpeed > 1.8) {
        a.lastHitAtSec = this.elapsedSec;
        b.lastHitAtSec = this.elapsedSec;
        const ramDmg = Math.min(4, Math.floor(relSpeed * 0.6));
        if (ramDmg > 0) {
          if (aFrontHit) {
            b.hp = Math.max(0, b.hp - ramDmg);
            a.damageDealt += ramDmg;
            a.aggressionHits += 1;
          }
          if (bFrontHit) {
            a.hp = Math.max(0, a.hp - ramDmg);
            b.damageDealt += ramDmg;
            b.aggressionHits += 1;
          }
        }
        strongestEvent = {
          position: mid,
          energyJ: 0.5 * 54 * relSpeed * relSpeed,
          attacker: idA,
          defender: idB,
        };
      }
    }

    return strongestEvent;
  }

  private resolveRobotVsProp(id: 'red' | 'blue', propIdx: number): ImpactEvent | null {
    const r = this.robots.get(id);
    const prop = this.props[propIdx];
    if (!r || !prop) return null;
    if (this.elapsedSec - r.lastHitAtSec < 0.15) return null;

    const pR = r.body.translation();
    const pP = prop.body.translation();
    const dir = new THREE.Vector3(pP.x - pR.x, 0, pP.z - pR.z).normalize();
    const e = computeWeaponEnergyJ(r.spec.weaponInertiaKgM2, r.weaponRpm);
    if (e > 250) {
      r.lastHitAtSec = this.elapsedSec;
      const ratio = Math.min(1, e / 10_000);
      prop.body.applyImpulse({ x: dir.x * 260 * ratio, y: 180 * ratio, z: dir.z * 260 * ratio }, true);
      r.weaponRpm *= 0.72;
      return {
        position: new THREE.Vector3(pP.x, pP.y, pP.z),
        energyJ: e,
        attacker: id,
        defender: 'prop',
      };
    }
    return null;
  }

  private resolveRobotVsWall(id: 'red' | 'blue'): ImpactEvent | null {
    const r = this.robots.get(id);
    if (!r) return null;
    if (this.elapsedSec - r.lastHitAtSec < 0.2) return null;

    const lv = r.body.linvel();
    const speed = Math.hypot(lv.x, lv.z);
    const e = computeWeaponEnergyJ(r.spec.weaponInertiaKgM2, r.weaponRpm);
    if (speed > 2.6 || e > 2000) {
      r.lastHitAtSec = this.elapsedSec;
      const p = r.body.translation();
      return {
        position: new THREE.Vector3(p.x, Math.max(0.15, p.y), p.z),
        energyJ: Math.max(e * 0.25, 0.5 * r.spec.massKg * speed * speed),
        attacker: id,
        defender: 'wall',
      };
    }
    return null;
  }

  getSnapshot(id: 'red' | 'blue'): TransformSnapshot | null {
    const r = this.robots.get(id);
    if (!r) return null;
    const t = r.body.translation();
    const q = r.body.rotation();
    const lv = r.body.linvel();
    const av = r.body.angvel();
    return {
      p: [t.x, t.y, t.z],
      q: [q.x, q.y, q.z, q.w],
      lv: [lv.x, lv.y, lv.z],
      av: [av.x, av.y, av.z],
      wAngle: r.weaponAngleRad,
      wLift: r.weaponLiftRad,
      wheelAngle: r.wheelAngleRad,
    };
  }
}
