import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { ArenaConfig, getArenaConfig } from '../arena/KstuArena';
import { ChassisColliderSpec, WheelColliderSpec } from '../robot/ModelLoader';
import { computeWeaponEnergyJ } from '../robot/RobotCatalog';
import { ControlInput, getSlotTeam, RobotSpec, SlotId, TransformSnapshot } from '../types';

export interface ImpactEvent {
  position: THREE.Vector3;
  energyJ: number;
  attacker: SlotId | 'wall' | 'hazard';
  defender: SlotId | 'prop' | 'wall';
}

export interface PhysicsRobot {
  id: SlotId;
  spec: RobotSpec;
  body: RAPIER.RigidBody;
  colliderHandles: number[];
  lowestColliderY: number;
  weaponRpm: number;
  weaponAngleRad: number;
  weaponLiftRad: number;
  flipperCooldownSec: number;
  selfRightCooldownSec: number;
  wheelAngleRad: number;
  wheelAngleRightRad: number;
  hp: number;
  inverted: boolean;
  failsafe: boolean;
  failsafeTimerSec: number;
  damageDealt: number;
  aggressionHits: number;
  lastHitAtSec: number;
  lastHazardAtSec: number;
  dashActiveUntilSec: number;
  punchActiveSec: number;
  crushTargetSlot: SlotId | null;
  crushHoldSec: number;
  crushTickAccum: number;
  airbornePeakY: number;
  wasAirborne: boolean;
  lastAttackerSlot: SlotId | null;
  lastAttackedAtSec: number;
  flamethrowerActive: boolean;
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
  private arenaConfig: ArenaConfig = getArenaConfig('expanded_obstacles');
  private arenaBodies: Array<{ body: RAPIER.RigidBody; colliderHandle: number }> = [];
  private robots = new Map<SlotId, PhysicsRobot>();
  private colliderToEntity = new Map<
    number,
    { kind: 'robot'; id: SlotId } | { kind: 'prop'; index: number } | { kind: 'wall' }
  >();
  private props: PhysicsProp[] = [];
  private elapsedSec = 0;
  private teamMode = false;

  setTeamMode(enabled: boolean): void {
    this.teamMode = enabled;
  }

  private isTeammate(a: SlotId, b: SlotId): boolean {
    return this.teamMode && a !== b && getSlotTeam(a) === getSlotTeam(b);
  }

  async init(initialConfig: ArenaConfig = getArenaConfig('expanded_obstacles')): Promise<void> {
    await RAPIER.init();
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.eventQueue = new RAPIER.EventQueue(true);
    this.rebuildArena(initialConfig);
  }

  rebuildArena(config: ArenaConfig): void {
    this.arenaConfig = config;
    for (const item of this.arenaBodies) {
      this.colliderToEntity.delete(item.colliderHandle);
      this.world.removeRigidBody(item.body);
    }
    this.arenaBodies = [];

    const HS = config.halfSize;
    const H = config.height;

    const addStatic = (
      cx: number,
      cy: number,
      cz: number,
      colDesc: RAPIER.ColliderDesc,
      isWall: boolean,
    ) => {
      const rb = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz));
      if (isWall) {
        colDesc.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
      }
      const col = this.world.createCollider(colDesc, rb);
      this.arenaBodies.push({ body: rb, colliderHandle: col.handle });
      if (isWall) {
        this.colliderToEntity.set(col.handle, { kind: 'wall' });
      }
    };

    // Steel floor (top at Y = 0)
    addStatic(
      0,
      -0.25,
      0,
      RAPIER.ColliderDesc.cuboid(HS + 0.5, 0.25, HS + 0.5).setFriction(0.72).setRestitution(0.08),
      false,
    );
    // Ceiling
    addStatic(
      0,
      H + 0.2,
      0,
      RAPIER.ColliderDesc.cuboid(HS + 0.5, 0.2, HS + 0.5).setFriction(0.3).setRestitution(0.2),
      false,
    );

    // 4 Perimeter walls
    const wallH = H / 2;
    addStatic(0, wallH, -HS - 0.15, RAPIER.ColliderDesc.cuboid(HS + 0.3, wallH, 0.15).setFriction(0.25).setRestitution(0.35), true);
    addStatic(0, wallH, HS + 0.15, RAPIER.ColliderDesc.cuboid(HS + 0.3, wallH, 0.15).setFriction(0.25).setRestitution(0.35), true);
    addStatic(-HS - 0.15, wallH, 0, RAPIER.ColliderDesc.cuboid(0.15, wallH, HS + 0.3).setFriction(0.25).setRestitution(0.35), true);
    addStatic(HS + 0.15, wallH, 0, RAPIER.ColliderDesc.cuboid(0.15, wallH, HS + 0.3).setFriction(0.25).setRestitution(0.35), true);

    if (config.hasObstacles) {
      // Center traversable frustum ramp
      if (config.ramp) {
        const { halfBottom, halfTop, height } = config.ramp;
        const pts = new Float32Array([
          -halfBottom, 0, -halfBottom,
           halfBottom, 0, -halfBottom,
           halfBottom, 0,  halfBottom,
          -halfBottom, 0,  halfBottom,
          -halfTop, height, -halfTop,
           halfTop, height, -halfTop,
           halfTop, height,  halfTop,
          -halfTop, height,  halfTop,
        ]);
        const hull = RAPIER.ColliderDesc.convexHull(pts);
        if (hull) {
          hull.setFriction(0.65).setRestitution(0.1);
          addStatic(0, 0, 0, hull, false);
        }
      }

      // 4 Bumper Pillars (high restitution bounce!)
      for (const p of config.pillars) {
        addStatic(
          p.x,
          p.height / 2,
          p.z,
          RAPIER.ColliderDesc.cylinder(p.height / 2, p.radius).setFriction(0.25).setRestitution(0.65),
          true,
        );
      }

      // 2 Side Wall Deflectors
      for (const d of config.deflectors) {
        addStatic(
          d.x,
          d.h / 2,
          d.z,
          RAPIER.ColliderDesc.cuboid(d.w / 2, d.h / 2, d.d / 2).setFriction(0.3).setRestitution(0.4),
          true,
        );
      }
    }
  }

  clearRobots(): void {
    for (const r of this.robots.values()) {
      for (const h of r.colliderHandles) {
        this.colliderToEntity.delete(h);
      }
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

  spawnRobot(
    id: SlotId,
    spec: RobotSpec,
    pos: THREE.Vector3,
    yawRad: number,
    colliderLayout?: { chassis: ChassisColliderSpec | null; wheels: WheelColliderSpec[]; lowestY?: number },
  ): PhysicsRobot {
    const existing = this.robots.get(id);
    if (existing) {
      for (const h of existing.colliderHandles) {
        this.colliderToEntity.delete(h);
      }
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
    const colliderHandles: number[] = [];

    const wheels = colliderLayout?.wheels ?? [];
    const cSpec = colliderLayout?.chassis;
    const hx = cSpec ? cSpec.hx : spec.dimensions.width * 0.48;
    const hy = cSpec ? cSpec.hy : spec.dimensions.height * 0.48;
    const hz = cSpec ? cSpec.hz : spec.dimensions.length * 0.48;
    const chassisMass = wheels.length > 0 ? spec.massKg * 0.72 : spec.massKg;

    const colDesc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(cSpec ? cSpec.cx : 0, cSpec ? cSpec.cy : 0, cSpec ? cSpec.cz : 0)
      .setMass(chassisMass)
      .setFriction(0.22)
      .setRestitution(0.18)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);

    const collider = this.world.createCollider(colDesc, body);
    this.colliderToEntity.set(collider.handle, { kind: 'robot', id });
    colliderHandles.push(collider.handle);

    if (wheels.length > 0) {
      const wheelMass = (spec.massKg * 0.28) / wheels.length;
      for (const w of wheels) {
        const wDesc = RAPIER.ColliderDesc.cylinder(w.halfWidth, w.radius)
          .setTranslation(w.x, w.y, w.z)
          .setRotation({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 })
          .setMass(wheelMass)
          .setFriction(0.16)
          .setRestitution(0.14)
          .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
        const wCol = this.world.createCollider(wDesc, body);
        this.colliderToEntity.set(wCol.handle, { kind: 'robot', id });
        colliderHandles.push(wCol.handle);
      }
    }

    const lowestColliderY = colliderLayout?.lowestY ?? (cSpec ? cSpec.cy - hy : -hy);

    const robot: PhysicsRobot = {
      id,
      spec,
      body,
      colliderHandles,
      lowestColliderY,
      weaponRpm: 0,
      weaponAngleRad: 0,
      weaponLiftRad: 0,
      flipperCooldownSec: 0,
      selfRightCooldownSec: 0,
      wheelAngleRad: 0,
      wheelAngleRightRad: 0,
      hp: spec.maxHp,
      inverted: false,
      failsafe: false,
      failsafeTimerSec: 0,
      damageDealt: 0,
      aggressionHits: 0,
      lastHitAtSec: -10,
      lastHazardAtSec: -10,
      dashActiveUntilSec: -10,
      punchActiveSec: 0,
      crushTargetSlot: null,
      crushHoldSec: 0,
      crushTickAccum: 0,
      airbornePeakY: pos.y,
      wasAirborne: false,
      lastAttackerSlot: null,
      lastAttackedAtSec: -10,
      flamethrowerActive: false,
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

  getRobot(id: SlotId): PhysicsRobot | undefined {
    return this.robots.get(id);
  }

  getAllRobots(): PhysicsRobot[] {
    return Array.from(this.robots.values());
  }

  getAllProps(): PhysicsProp[] {
    return this.props;
  }

  step(
    dt: number,
    inputs: Partial<Record<SlotId, ControlInput>>,
    weaponAllowed: boolean,
    driveAllowed: boolean,
  ): ImpactEvent[] {
    this.elapsedSec += dt;

    const weaponImpacts: ImpactEvent[] = [];
    for (const [id, robot] of this.robots.entries()) {
      const input = inputs[id];
      this.applyRobotControls(robot, input, dt, weaponAllowed, driveAllowed, weaponImpacts);
    }

    this.world.timestep = dt;
    this.world.step(this.eventQueue);

    const impacts: ImpactEvent[] = [...weaponImpacts];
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

    // Check floor killsaw hazards
    if (this.arenaConfig.hasObstacles && this.arenaConfig.floorSaws.length > 0) {
      for (const r of this.robots.values()) {
        if (r.hp <= 0 || this.elapsedSec - r.lastHazardAtSec < 0.85) continue;
        const p = r.body.translation();
        if (p.y > 0.35) continue;
        for (const saw of this.arenaConfig.floorSaws) {
          const dx = p.x - saw.x;
          const dz = p.z - saw.z;
          const dist = Math.hypot(dx, dz);
          if (dist < saw.radius + 0.14) {
            r.lastHazardAtSec = this.elapsedSec;
            const nx = dist > 0.01 ? dx / dist : 1;
            const nz = dist > 0.01 ? dz / dist : 0;
            r.body.applyImpulse({ x: nx * 95, y: 120, z: nz * 95 }, true);
            r.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * 35, y: 45, z: (Math.random() - 0.5) * 35 }, true);
            r.hp = Math.max(0, r.hp - 3);
            impacts.push({
              position: new THREE.Vector3(p.x, 0.12, p.z),
              energyJ: 2200,
              attacker: 'hazard',
              defender: r.id,
            });
            break;
          }
        }
      }
    }

    // Safety floor anti-tunneling guard & fall damage (for high flipper launches like Hydra)
    for (const r of this.robots.values()) {
      const p = r.body.translation();
      const minCenterY = Math.max(0.08, -r.lowestColliderY);
      if (p.y < minCenterY * 0.35) {
        r.body.setTranslation({ x: p.x, y: minCenterY + 0.01, z: p.z }, true);
        const lv = r.body.linvel();
        if (lv.y < 0) r.body.setLinvel({ x: lv.x, y: 0, z: lv.z }, true);
      }

      const curPos = r.body.translation();
      const qCur = r.body.rotation();
      const upCur = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(qCur.x, qCur.y, qCur.z, qCur.w));
      const nearGround = curPos.y < Math.max(minCenterY, r.spec.dimensions.height * 0.5) + 0.35 && Math.abs(upCur.y) > 0.35;
      if (!nearGround) {
        r.wasAirborne = true;
        if (curPos.y > r.airbornePeakY) r.airbornePeakY = curPos.y;
      } else if (r.wasAirborne) {
        const dropM = r.airbornePeakY - curPos.y;
        r.wasAirborne = false;
        r.airbornePeakY = curPos.y;
        if (dropM > 1.8 && r.hp > 0) {
          const fallDmg = Math.min(16, Math.max(3, Math.round((dropM - 1.5) * 4.5)));
          r.hp = Math.max(0, r.hp - fallDmg);
          if (r.lastAttackerSlot && this.elapsedSec - r.lastAttackedAtSec < 4.5) {
            const att = this.robots.get(r.lastAttackerSlot);
            if (att) att.damageDealt += fallDmg;
          }
          impacts.push({
            position: new THREE.Vector3(curPos.x, curPos.y, curPos.z),
            energyJ: fallDmg * 180,
            attacker: r.lastAttackerSlot ?? 'wall',
            defender: r.id,
          });
        }
      } else {
        r.airbornePeakY = curPos.y;
      }
    }

    // Sync prop meshes
    for (const p of this.props) {
      const t = p.body.translation();
      if (t.y < 0.05) {
        const safeY = p.kind === 'dummy' ? 0.18 : 0.175;
        p.body.setTranslation({ x: t.x, y: safeY, z: t.z }, true);
        const lv = p.body.linvel();
        if (lv.y < 0) p.body.setLinvel({ x: lv.x, y: 0, z: lv.z }, true);
      }
      const pos = p.body.translation();
      const r = p.body.rotation();
      p.mesh.position.set(pos.x, pos.y, pos.z);
      p.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }

    return impacts;
  }

  private isHighClearanceProtected(defender: PhysicsRobot, attacker: PhysicsRobot): boolean {
    if (!defender.spec.highClearance) return false;
    const wt = attacker.spec.weaponType;
    if (attacker.spec.id === 'grom_oh' || wt === 'hammer' || wt === 'hammersaw' || wt === 'lifter_spinner') {
      return false;
    }
    return wt === 'horiz_spinner' || wt === 'flipper' || wt === 'wedge' || attacker.spec.dimensions.height < 0.30;
  }

  private applyRobotControls(
    robot: PhysicsRobot,
    input: ControlInput | undefined,
    dt: number,
    weaponAllowed: boolean,
    driveAllowed: boolean,
    impacts: ImpactEvent[],
  ): void {
    const rot = robot.body.rotation();
    const quat = new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
    robot.inverted = up.y < 0;

    const activeFailsafe = !input || input.failsafe;
    robot.failsafe = activeFailsafe;

    const lv = robot.body.linvel();
    const av = robot.body.angvel();
    const pos = robot.body.translation();

    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
    const right = new THREE.Vector3(-1, 0, 0).applyQuaternion(quat);

    // Only allow upside-down driving for explicitly invertible robots (e.g. Tombstone / ЭЛЬДАР)
    const uprightEnough = up.y > 0.45 || (Boolean(robot.spec.invertible) && up.y < -0.45);
    // Allow grounded driving even on the 0.19m center pyramid ramp
    const lowestExtent = Math.max(0.10, -robot.lowestColliderY);
    const grounded = pos.y < Math.max(lowestExtent, robot.spec.dimensions.height * 0.5) + 0.35 && uprightEnough;

    if (robot.selfRightCooldownSec > 0) {
      robot.selfRightCooldownSec = Math.max(0, robot.selfRightCooldownSec - dt);
    }

    const srimechWeapon =
      weaponAllowed &&
      Boolean(input && input.weapon > 0.5) &&
      (robot.spec.weaponType === 'flipper' ||
        robot.spec.weaponType === 'lifter' ||
        robot.spec.weaponType === 'lifter_spinner' ||
        robot.spec.weaponType === 'punch_drum' ||
        robot.spec.weaponType === 'hammer' ||
        robot.spec.weaponType === 'hammersaw');
    const wantSelfRight = Boolean(input?.selfRight) || srimechWeapon;

    if (driveAllowed && !activeFailsafe && robot.hp > 0 && robot.selfRightCooldownSec <= 0 && up.y < 0.55 && wantSelfRight) {
      robot.selfRightCooldownSec = 1.1;
      const worldUp = new THREE.Vector3(0, 1, 0);
      const axis = up.clone().cross(worldUp);
      if (axis.lengthSq() < 1e-4) {
        axis.copy(forward);
      }
      axis.normalize();
      robot.body.setTranslation({ x: pos.x, y: Math.max(pos.y, 0.24), z: pos.z }, true);
      robot.body.setLinvel({ x: lv.x * 0.4, y: 4.5, z: lv.z * 0.4 }, true);
      robot.body.setAngvel({ x: axis.x * 10.5, y: 0, z: axis.z * 10.5 }, true);
      if (robot.spec.weaponType === 'flipper' || robot.spec.weaponType === 'lifter' || robot.spec.weaponType === 'hammer') {
        robot.weaponLiftRad = 0.9;
      }
    }

    if (grounded && driveAllowed && !activeFailsafe && input && robot.hp > 0) {
      const invSign = input.invertDrive ? -1 : 1;
      const throttle = THREE.MathUtils.clamp(input.throttle, -1, 1) * invSign;
      const steer = THREE.MathUtils.clamp(input.steer, -1, 1);
      const strafe = THREE.MathUtils.clamp(input.strafe ?? 0, -1, 1) * invSign;

      const velVec = new THREE.Vector3(lv.x, 0, lv.z);
      const fwdSpeed = velVec.dot(forward);
      const latSpeed = velVec.dot(right);
      const pureSpin = Math.abs(throttle) < 0.08 && Math.abs(steer) > 0.1;

      if (pureSpin) {
        // Clamp longitudinal drift so pure turn spins cleanly around the robot's vertical axis
        const holdImpulse = forward.clone().multiplyScalar(-fwdSpeed * robot.spec.massKg * 12.0 * dt);
        robot.body.applyImpulse({ x: holdImpulse.x, y: 0, z: holdImpulse.z }, true);
      } else {
        const desiredSpeed = throttle * robot.spec.maxSpeedMps;
        const speedErr = desiredSpeed - fwdSpeed;
        const maxAccelForce = robot.spec.driveForceN;
        const driveForceMag = THREE.MathUtils.clamp(speedErr * 220, -maxAccelForce, maxAccelForce);
        const driveImpulse = forward.clone().multiplyScalar(driveForceMag * dt);
        robot.body.applyImpulse({ x: driveImpulse.x, y: 0, z: driveImpulse.z }, true);
      }

      if (robot.spec.omniDrive && Math.abs(strafe) > 0.05) {
        const desiredLat = strafe * robot.spec.maxSpeedMps * 0.85;
        const latErr = desiredLat - latSpeed;
        const latForce = THREE.MathUtils.clamp(latErr * 200, -robot.spec.driveForceN, robot.spec.driveForceN);
        const latImpulse = right.clone().multiplyScalar(latForce * dt);
        robot.body.applyImpulse({ x: latImpulse.x, y: 0, z: latImpulse.z }, true);
      } else {
        const lateralGripForce = -latSpeed * robot.spec.massKg * (pureSpin ? 12.0 : 9.0);
        const latImpulse = right.clone().multiplyScalar(lateralGripForce * dt);
        robot.body.applyImpulse({ x: latImpulse.x, y: 0, z: latImpulse.z }, true);
      }

      const w = robot.spec.dimensions.width;
      const l = robot.spec.dimensions.length;
      const approxIyy = (robot.spec.massKg * (w * w + l * l)) / 12;
      const desiredYawRate = -steer * 5.8;
      const yawErr = desiredYawRate - av.y;
      const maxYawTorque = Math.max(robot.spec.turnTorqueNm * 1.8, approxIyy * 44);
      const yawGain = Math.max(58, approxIyy * 22);
      const yawTorque = THREE.MathUtils.clamp(yawErr * yawGain, -maxYawTorque, maxYawTorque);
      robot.body.applyTorqueImpulse({ x: 0, y: yawTorque * dt, z: 0 }, true);

      const turnRim = -av.y * (w * 0.5);
      robot.wheelAngleRad += ((fwdSpeed + turnRim) / 0.075) * dt;
      robot.wheelAngleRightRad += ((fwdSpeed - turnRim) / 0.075) * dt;
    }

    if (robot.flipperCooldownSec > 0) {
      robot.flipperCooldownSec = Math.max(0, robot.flipperCooldownSec - dt);
    }
    if (robot.punchActiveSec > 0) {
      robot.punchActiveSec = Math.max(0, robot.punchActiveSec - dt);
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
      const visualOmega = Math.min(omega, 23.5);
      robot.weaponAngleRad = (robot.weaponAngleRad + visualOmega * dt) % (Math.PI * 2);

      if (robot.spec.weaponType === 'vert_spinner' && robot.weaponRpm > 800 && Math.abs(av.y) > 0.4) {
        const gyroScale = robot.spec.gyroScale ?? 1.0;
        const gyroRoll = av.y * (robot.weaponRpm / robot.spec.weaponMaxRpm) * 18 * gyroScale * dt;
        const rollTorque = forward.clone().multiplyScalar(gyroRoll);
        robot.body.applyTorqueImpulse({ x: rollTorque.x, y: 0, z: rollTorque.z }, true);
      }
    } else if (robot.spec.weaponType === 'lifter_spinner') {
      const active = weaponAllowed && !activeFailsafe && robot.hp > 0;
      const triggered = active && Boolean(input && input.weapon > 0.5);
      // Spin disc ONLY while user holds weapon input (no automatic spin!)
      const targetRpm = triggered ? robot.spec.weaponMaxRpm : 0;
      if (targetRpm > robot.weaponRpm) {
        const spinRate = robot.spec.weaponMaxRpm / Math.max(0.45, robot.spec.weaponSpinUpSec * 0.65);
        robot.weaponRpm = Math.min(targetRpm, robot.weaponRpm + spinRate * dt);
      } else {
        const coastSec = Math.min(2.2, Math.max(0.6, robot.spec.weaponCoastDownSec));
        const coastRate = robot.spec.weaponMaxRpm / coastSec;
        robot.weaponRpm = Math.max(0, robot.weaponRpm - coastRate * dt);
      }
      const visualOmega = Math.min((robot.weaponRpm * Math.PI * 2) / 60, 23.5);
      robot.weaponAngleRad = (robot.weaponAngleRad + visualOmega * dt) % (Math.PI * 2);

      if (triggered && robot.flipperCooldownSec <= 0) {
        robot.weaponLiftRad = 1.0;
        robot.flipperCooldownSec = robot.spec.weaponCooldownSec ?? 1.15;
        const sawE = computeWeaponEnergyJ(robot.spec.weaponInertiaKgM2, robot.weaponRpm);
        const bonusDmg = Math.round(Math.min(1.1, Math.max(0.25, sawE / 15_000)) * 8);
        this.tryFlipperStrike(robot, impacts, (robot.spec.weaponDamage ?? 9) + bonusDmg);
        robot.weaponRpm *= 0.72;
      } else {
        robot.weaponLiftRad = Math.max(0, robot.weaponLiftRad - dt * 1.9);
      }
    } else if (robot.spec.weaponType === 'punch_drum') {
      const active = weaponAllowed && !activeFailsafe && robot.hp > 0;
      const triggered = active && Boolean(input && input.weapon > 0.5);
      // Spin drum ONLY while user holds weapon input (no automatic spin!)
      const targetRpm = triggered ? robot.spec.weaponMaxRpm : 0;
      if (targetRpm > robot.weaponRpm) {
        const spinRate = robot.spec.weaponMaxRpm / Math.max(0.45, robot.spec.weaponSpinUpSec * 0.65);
        robot.weaponRpm = Math.min(targetRpm, robot.weaponRpm + spinRate * dt);
      } else {
        const coastSec = Math.min(2.0, Math.max(0.6, robot.spec.weaponCoastDownSec));
        const coastRate = robot.spec.weaponMaxRpm / coastSec;
        robot.weaponRpm = Math.max(0, robot.weaponRpm - coastRate * dt);
      }
      const visualOmega = Math.min((robot.weaponRpm * Math.PI * 2) / 60, 23.5);
      robot.weaponAngleRad = (robot.weaponAngleRad + visualOmega * dt) % (Math.PI * 2);

      if (triggered && robot.flipperCooldownSec <= 0) {
        robot.punchActiveSec = 0.42;
        robot.flipperCooldownSec = robot.spec.weaponCooldownSec ?? 1.0;
        this.tryPunchDrumStrike(robot, impacts);
      }
      if (robot.punchActiveSec > 0.14) {
        robot.weaponLiftRad = Math.min(1.0, robot.weaponLiftRad + dt * 9.0);
      } else {
        robot.weaponLiftRad = Math.max(0, robot.weaponLiftRad - dt * 2.2);
      }
    } else if (robot.spec.weaponType === 'hammer' || robot.spec.weaponType === 'hammersaw') {
      const triggered = weaponAllowed && !activeFailsafe && input && robot.hp > 0 && input.weapon > 0.5;
      if (robot.spec.weaponType === 'hammersaw') {
        const targetRpm = triggered ? robot.spec.weaponMaxRpm : 0;
        if (targetRpm > robot.weaponRpm) {
          const spinRate = robot.spec.weaponMaxRpm / Math.max(0.35, robot.spec.weaponSpinUpSec);
          robot.weaponRpm = Math.min(targetRpm, robot.weaponRpm + spinRate * dt);
        } else {
          const coastSec = Math.min(1.8, Math.max(0.5, robot.spec.weaponCoastDownSec));
          const coastRate = robot.spec.weaponMaxRpm / coastSec;
          robot.weaponRpm = Math.max(0, robot.weaponRpm - coastRate * dt);
        }
        const visualOmega = Math.min((robot.weaponRpm * Math.PI * 2) / 60, 23.5);
        robot.weaponAngleRad = (robot.weaponAngleRad + visualOmega * dt) % (Math.PI * 2);
      }
      if (triggered && robot.flipperCooldownSec <= 0) {
        robot.weaponLiftRad =
          robot.spec.id === 'sawblaze'
            ? 0.96
            : robot.spec.id === 'skorpion_hs'
              ? 0.86
              : robot.spec.id === 'shatter'
                ? 1.38
                : 1.65;
        robot.flipperCooldownSec = robot.spec.weaponCooldownSec ?? 1.1;
        if (robot.spec.weaponType === 'hammersaw') {
          robot.punchActiveSec = 0.26;
        }
        this.tryHammerStrike(robot, robot.spec.weaponDamage ?? 11, impacts);
      } else if (robot.spec.weaponType === 'hammersaw' && robot.punchActiveSec > 0) {
        // Brief saw-cut hold at bottom of stroke so SawBlaze/Skorpion visibly press into opponent
      } else {
        const returnRate = robot.spec.weaponType === 'hammersaw' ? 2.0 : 4.2;
        robot.weaponLiftRad = Math.max(0, robot.weaponLiftRad - dt * returnRate);
      }
    } else if (robot.spec.weaponType === 'crusher') {
      const triggered = weaponAllowed && !activeFailsafe && input && robot.hp > 0 && input.weapon > 0.5;
      if (triggered && robot.flipperCooldownSec <= 0 && robot.crushTargetSlot === null) {
        robot.weaponLiftRad = robot.spec.id === 'quantum' ? 0.48 : 0.45;
        robot.flipperCooldownSec = robot.spec.weaponCooldownSec ?? 1.5;
        this.tryCrusherClamp(robot, impacts);
      } else if (robot.crushTargetSlot !== null && robot.crushHoldSec > 0) {
        this.stepCrusherHold(robot, dt, weaponAllowed && !activeFailsafe && robot.hp > 0, forward, impacts);
      } else {
        robot.crushTargetSlot = null;
        robot.weaponLiftRad = Math.max(0, robot.weaponLiftRad - dt * 2.2);
      }
    } else if (robot.spec.weaponType === 'flamethrower') {
      const firing = Boolean(weaponAllowed && !activeFailsafe && input && robot.hp > 0 && input.weapon > 0.5);
      robot.flamethrowerActive = firing;
      if (firing) {
        this.applyFlamethrowerTick(robot, dt);
      }
    } else if (robot.spec.weaponType === 'dash_ram') {
      const triggered = weaponAllowed && !activeFailsafe && input && robot.hp > 0 && input.weapon > 0.5;
      if (triggered && robot.flipperCooldownSec <= 0) {
        robot.weaponLiftRad = 1.0;
        robot.flipperCooldownSec = robot.spec.weaponCooldownSec ?? 1.35;
        robot.dashActiveUntilSec = this.elapsedSec + 0.45;
        const imp = robot.spec.flipperImpulseNs || 340;
        robot.body.applyImpulse({ x: forward.x * imp, y: 12, z: forward.z * imp }, true);
      } else {
        robot.weaponLiftRad = Math.max(0, robot.weaponLiftRad - dt * 2.5);
      }
    } else {
      // flipper, wedge, lifter
      const triggered = weaponAllowed && !activeFailsafe && input && robot.hp > 0 && input.weapon > 0.5;
      if (triggered && robot.flipperCooldownSec <= 0) {
        robot.weaponLiftRad =
          robot.spec.weaponType === 'lifter' || robot.spec.id === 'hydra' ? 0.95 : 0.85;
        robot.flipperCooldownSec = robot.spec.weaponCooldownSec ?? 1.15;
        this.tryFlipperStrike(robot, impacts);
      } else {
        robot.weaponLiftRad = Math.max(0, robot.weaponLiftRad - dt * 2.4);
      }
    }
  }

  private applyFlamethrowerTick(attacker: PhysicsRobot, dt: number): void {
    const pA = attacker.body.translation();
    const qA = attacker.body.rotation();
    const quatA = new THREE.Quaternion(qA.x, qA.y, qA.z, qA.w);
    const fwdA = new THREE.Vector3(0, 0, 1).applyQuaternion(quatA);
    const posA = new THREE.Vector3(pA.x, pA.y, pA.z);
    const dps = attacker.spec.weaponDamage ?? 13;

    for (const target of this.robots.values()) {
      if (target.id === attacker.id || target.hp <= 0 || this.isTeammate(attacker.id, target.id)) continue;
      const pB = target.body.translation();
      const delta = new THREE.Vector3(pB.x, pB.y, pB.z).sub(posA);
      const dist = delta.length();
      if (dist < 1.85 && delta.normalize().dot(fwdA) > 0.58) {
        const dmg = dps * dt;
        target.hp = Math.max(0, target.hp - dmg);
        attacker.damageDealt += dmg;
      }
    }
  }

  private tryCrusherClamp(attacker: PhysicsRobot, impacts: ImpactEvent[]): void {
    const pA = attacker.body.translation();
    const qA = attacker.body.rotation();
    const quatA = new THREE.Quaternion(qA.x, qA.y, qA.z, qA.w);
    const fwdA = new THREE.Vector3(0, 0, 1).applyQuaternion(quatA);
    const posA = new THREE.Vector3(pA.x, pA.y, pA.z);

    for (const target of this.robots.values()) {
      if (target.id === attacker.id || target.hp <= 0 || this.isTeammate(attacker.id, target.id)) continue;
      const pB = target.body.translation();
      const delta = new THREE.Vector3(pB.x, pB.y, pB.z).sub(posA);
      if (delta.length() < 1.38 && delta.normalize().dot(fwdA) > 0.35) {
        const imp = attacker.spec.flipperImpulseNs || 220;
        target.body.applyImpulse({ x: -fwdA.x * 45, y: imp * 0.25, z: -fwdA.z * 45 }, true);
        const dmg = Math.round((attacker.spec.weaponDamage ?? 20) * 0.5);
        target.hp = Math.max(0, target.hp - dmg);
        target.lastAttackerSlot = attacker.id;
        target.lastAttackedAtSec = this.elapsedSec;
        attacker.damageDealt += dmg;
        attacker.aggressionHits += 1;
        attacker.crushTargetSlot = target.id;
        attacker.crushHoldSec = 1.65;
        attacker.crushTickAccum = 0;
        impacts.push({
          position: new THREE.Vector3((pA.x + pB.x) * 0.5, (pA.y + pB.y) * 0.5, (pA.z + pB.z) * 0.5),
          energyJ: 2600,
          attacker: attacker.id,
          defender: target.id,
        });
        break;
      }
    }

    for (const prop of this.props) {
      const pP = prop.body.translation();
      const delta = new THREE.Vector3(pP.x, pP.y, pP.z).sub(posA);
      if (delta.length() < 1.35 && delta.normalize().dot(fwdA) > 0.35) {
        const imp = attacker.spec.flipperImpulseNs || 240;
        prop.body.applyImpulse({ x: -fwdA.x * 55, y: imp * 0.4, z: -fwdA.z * 55 }, true);
        impacts.push({
          position: new THREE.Vector3(pP.x, pP.y, pP.z),
          energyJ: 2000,
          attacker: attacker.id,
          defender: 'prop',
        });
      }
    }
  }

  private stepCrusherHold(
    attacker: PhysicsRobot,
    dt: number,
    canHold: boolean,
    fwdA: THREE.Vector3,
    impacts: ImpactEvent[],
  ): void {
    if (!canHold || attacker.crushTargetSlot === null) {
      attacker.crushTargetSlot = null;
      attacker.crushHoldSec = 0;
      return;
    }
    const target = this.robots.get(attacker.crushTargetSlot);
    if (!target || target.hp <= 0) {
      attacker.crushTargetSlot = null;
      attacker.crushHoldSec = 0;
      return;
    }
    const pA = attacker.body.translation();
    const pB = target.body.translation();
    const delta = new THREE.Vector3(pB.x - pA.x, 0, pB.z - pA.z);
    if (delta.length() > 1.75) {
      attacker.crushTargetSlot = null;
      attacker.crushHoldSec = 0;
      return;
    }

    attacker.crushHoldSec = Math.max(0, attacker.crushHoldSec - dt);
    attacker.weaponLiftRad = attacker.spec.id === 'quantum' ? 0.45 : 0.42;
    const holdPos = new THREE.Vector3(pA.x + fwdA.x * 0.85, pA.y, pA.z + fwdA.z * 0.85);
    const pull = holdPos.sub(new THREE.Vector3(pB.x, pB.y, pB.z));
    target.body.applyImpulse({ x: pull.x * 260 * dt, y: -25 * dt, z: pull.z * 260 * dt }, true);

    attacker.crushTickAccum += dt;
    if (attacker.crushTickAccum >= 0.45) {
      attacker.crushTickAccum = 0;
      const tickDmg = 4;
      target.hp = Math.max(0, target.hp - tickDmg);
      target.lastAttackerSlot = attacker.id;
      target.lastAttackedAtSec = this.elapsedSec;
      attacker.damageDealt += tickDmg;
      impacts.push({
        position: new THREE.Vector3(pB.x, pB.y + 0.15, pB.z),
        energyJ: 1400,
        attacker: attacker.id,
        defender: target.id,
      });
    }
  }

  private tryPunchDrumStrike(attacker: PhysicsRobot, impacts: ImpactEvent[]): void {
    const pA = attacker.body.translation();
    const qA = attacker.body.rotation();
    const quatA = new THREE.Quaternion(qA.x, qA.y, qA.z, qA.w);
    const fwdA = new THREE.Vector3(0, 0, 1).applyQuaternion(quatA);
    const posA = new THREE.Vector3(pA.x, pA.y, pA.z);
    const drumE = computeWeaponEnergyJ(attacker.spec.weaponInertiaKgM2, attacker.weaponRpm);
    const drumBonus = Math.round(Math.min(1, drumE / 11_000) * 6);

    for (const target of this.robots.values()) {
      if (target.id === attacker.id || this.isTeammate(attacker.id, target.id)) continue;
      const pB = target.body.translation();
      const delta = new THREE.Vector3(pB.x, pB.y, pB.z).sub(posA);
      if (delta.length() < 1.28 && delta.normalize().dot(fwdA) > 0.35) {
        const imp = attacker.spec.flipperImpulseNs || 260;
        const massFactor = Math.max(0.9, target.spec.massKg / 62);
        target.body.applyImpulse(
          { x: fwdA.x * imp * 0.75 * massFactor, y: imp * 0.75 * massFactor, z: fwdA.z * imp * 0.75 * massFactor },
          true,
        );
        const dmg = (attacker.spec.weaponDamage ?? 11) + drumBonus;
        target.hp = Math.max(0, target.hp - dmg);
        target.lastAttackerSlot = attacker.id;
        target.lastAttackedAtSec = this.elapsedSec;
        attacker.damageDealt += dmg;
        attacker.aggressionHits += 1;
        attacker.weaponRpm *= 0.72;
        impacts.push({
          position: new THREE.Vector3((pA.x + pB.x) * 0.5, (pA.y + pB.y) * 0.5, (pA.z + pB.z) * 0.5),
          energyJ: Math.max(2500, drumE),
          attacker: attacker.id,
          defender: target.id,
        });
      }
    }

    for (const prop of this.props) {
      const pP = prop.body.translation();
      const delta = new THREE.Vector3(pP.x, pP.y, pP.z).sub(posA);
      if (delta.length() < 1.28 && delta.normalize().dot(fwdA) > 0.35) {
        prop.body.applyImpulse({ x: fwdA.x * 220, y: 185, z: fwdA.z * 220 }, true);
        attacker.weaponRpm *= 0.78;
        impacts.push({
          position: new THREE.Vector3(pP.x, pP.y, pP.z),
          energyJ: Math.max(2400, drumE),
          attacker: attacker.id,
          defender: 'prop',
        });
      }
    }
  }

  private tryHammerStrike(attacker: PhysicsRobot, damage: number, impacts: ImpactEvent[]): void {
    const pA = attacker.body.translation();
    const qA = attacker.body.rotation();
    const quatA = new THREE.Quaternion(qA.x, qA.y, qA.z, qA.w);
    const fwdA = new THREE.Vector3(0, 0, 1).applyQuaternion(quatA);
    const posA = new THREE.Vector3(pA.x, pA.y, pA.z);

    for (const target of this.robots.values()) {
      if (target.id === attacker.id || this.isTeammate(attacker.id, target.id)) continue;
      const pB = target.body.translation();
      const posB = new THREE.Vector3(pB.x, pB.y, pB.z);
      const delta = posB.clone().sub(posA);
      if (delta.length() < 1.32 && delta.normalize().dot(fwdA) > 0.3) {
        const imp = attacker.spec.flipperImpulseNs;
        const massFactor = Math.max(0.9, target.spec.massKg / 62);
        target.body.applyImpulse(
          { x: fwdA.x * imp * 0.45 * massFactor, y: imp * 0.45 * massFactor, z: fwdA.z * imp * 0.45 * massFactor },
          true,
        );
        target.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * 55, y: 0, z: (Math.random() - 0.5) * 55 }, true);
        target.hp = Math.max(0, target.hp - damage);
        target.lastAttackerSlot = attacker.id;
        target.lastAttackedAtSec = this.elapsedSec;
        attacker.damageDealt += damage;
        attacker.aggressionHits += 1;
        if (attacker.spec.weaponType === 'hammersaw') attacker.weaponRpm *= 0.65;
        impacts.push({
          position: new THREE.Vector3((pA.x + pB.x) * 0.5, (pA.y + pB.y) * 0.5, (pA.z + pB.z) * 0.5),
          energyJ: 3400,
          attacker: attacker.id,
          defender: target.id,
        });
      }
    }

    for (const prop of this.props) {
      const pP = prop.body.translation();
      const delta = new THREE.Vector3(pP.x, pP.y, pP.z).sub(posA);
      if (delta.length() < 1.32 && delta.normalize().dot(fwdA) > 0.3) {
        prop.body.applyImpulse({ x: fwdA.x * 185, y: 140, z: fwdA.z * 185 }, true);
        impacts.push({
          position: new THREE.Vector3(pP.x, pP.y, pP.z),
          energyJ: 2400,
          attacker: attacker.id,
          defender: 'prop',
        });
      }
    }
  }

  private tryFlipperStrike(attacker: PhysicsRobot, impacts: ImpactEvent[], damageOverride?: number): void {
    const pA = attacker.body.translation();
    const qA = attacker.body.rotation();
    const quatA = new THREE.Quaternion(qA.x, qA.y, qA.z, qA.w);
    const fwdA = new THREE.Vector3(0, 0, 1).applyQuaternion(quatA);
    const posA = new THREE.Vector3(pA.x, pA.y, pA.z);

    for (const target of this.robots.values()) {
      if (target.id === attacker.id || this.isTeammate(attacker.id, target.id)) continue;
      const pB = target.body.translation();
      const posB = new THREE.Vector3(pB.x, pB.y, pB.z);
      const delta = posB.clone().sub(posA);
      const dist = delta.length();
      if (dist < 1.32 && delta.normalize().dot(fwdA) > 0.35) {
        const protScale = this.isHighClearanceProtected(target, attacker) ? 0.4 : 1.0;
        const flipLiftBoost = attacker.spec.weaponType === 'flipper' ? 1.45 : 1.05;
        const massFactor = Math.max(0.85, target.spec.massKg / 62);
        const impulse = attacker.spec.flipperImpulseNs * protScale * massFactor;
        target.body.applyImpulse(
          { x: fwdA.x * impulse * 0.45, y: impulse * flipLiftBoost, z: fwdA.z * impulse * 0.45 },
          true,
        );
        target.body.applyTorqueImpulse(
          {
            x: (Math.random() - 0.5) * impulse * 0.25,
            y: 0,
            z: (Math.random() - 0.5) * impulse * 0.25,
          },
          true,
        );
        const rawDmg =
          damageOverride ??
          (attacker.spec.weaponDamage ?? (attacker.spec.weaponType === 'flipper' ? 7 : attacker.spec.weaponType === 'lifter' ? 5 : 3));
        const dmg = Math.max(1, Math.round(rawDmg * protScale));
        target.hp = Math.max(0, target.hp - dmg);
        target.lastAttackerSlot = attacker.id;
        target.lastAttackedAtSec = this.elapsedSec;
        attacker.damageDealt += dmg;
        attacker.aggressionHits += 1;
        impacts.push({
          position: new THREE.Vector3((pA.x + pB.x) * 0.5, (pA.y + pB.y) * 0.5, (pA.z + pB.z) * 0.5),
          energyJ: attacker.spec.weaponType === 'flipper' ? 2800 : 1800,
          attacker: attacker.id,
          defender: target.id,
        });
      }
    }

    for (const prop of this.props) {
      const pP = prop.body.translation();
      const delta = new THREE.Vector3(pP.x, pP.y, pP.z).sub(posA);
      if (delta.length() < 1.28 && delta.normalize().dot(fwdA) > 0.35) {
        const impulse = attacker.spec.flipperImpulseNs * (attacker.spec.weaponType === 'flipper' ? 1.3 : 1.0);
        prop.body.applyImpulse({ x: fwdA.x * impulse * 0.35, y: impulse * 0.9, z: fwdA.z * impulse * 0.35 }, true);
        impacts.push({
          position: new THREE.Vector3(pP.x, pP.y, pP.z),
          energyJ: 1800,
          attacker: attacker.id,
          defender: 'prop',
        });
      }
    }
  }

  private resolveRobotVsRobot(idA: SlotId, idB: SlotId): ImpactEvent | null {
    if (this.isTeammate(idA, idB)) return null;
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

    const aFrontHit = a.spec.fullBody360 || fwdA.dot(dirAtoB) > 0.32;
    const bFrontHit = b.spec.fullBody360 || fwdB.dot(dirAtoB.clone().negate()) > 0.32;

    const isActiveSpinner = (r: PhysicsRobot): boolean => {
      const wt = r.spec.weaponType;
      if (wt === 'vert_spinner' || wt === 'horiz_spinner' || wt === 'lifter_spinner') return true;
      return wt === 'punch_drum' && r.punchActiveSec > 0;
    };
    const spinnerScale = (r: PhysicsRobot): number => (r.spec.weaponType === 'lifter_spinner' ? 0.65 : 1.0);
    const eA = isActiveSpinner(a) && aFrontHit ? computeWeaponEnergyJ(a.spec.weaponInertiaKgM2, a.weaponRpm) * spinnerScale(a) : 0;
    const eB = isActiveSpinner(b) && bFrontHit ? computeWeaponEnergyJ(b.spec.weaponInertiaKgM2, b.weaponRpm) * spinnerScale(b) : 0;

    let strongestEvent: ImpactEvent | null = null;

    const applySpinnerStrike = (attacker: PhysicsRobot, defender: PhysicsRobot, energyJ: number, dir: THREE.Vector3) => {
      if (energyJ < 250) return;
      attacker.lastHitAtSec = this.elapsedSec;
      const protScale = this.isHighClearanceProtected(defender, attacker) ? 0.4 : 1.0;
      const ratio = Math.min(1.5, energyJ / 12_000);
      const massFactor = Math.max(0.85, defender.spec.massKg / 62);
      const isVert = attacker.spec.weaponType !== 'horiz_spinner';
      const launchUp = (isVert ? 280 : 95) * ratio * massFactor * protScale;
      const pushAway = 320 * ratio * massFactor * protScale;

      defender.body.applyImpulse({ x: dir.x * pushAway, y: launchUp, z: dir.z * pushAway }, true);
      defender.body.applyTorqueImpulse(
        {
          x: (Math.random() - 0.5) * 85 * ratio * massFactor,
          y: (attacker.spec.weaponType === 'horiz_spinner' ? 110 : 30) * ratio * massFactor,
          z: (Math.random() - 0.5) * 85 * ratio * massFactor,
        },
        true,
      );
      const recoil = attacker.spec.recoilScale ?? 1.0;
      attacker.body.applyImpulse(
        { x: -dir.x * pushAway * 0.35 * recoil, y: 20 * ratio * recoil, z: -dir.z * pushAway * 0.35 * recoil },
        true,
      );

      attacker.weaponRpm *= 0.65;

      let dmg = Math.round((4 + ratio * 15) * protScale);
      if (defender.spec.weaponType === 'punch_drum' && defender.punchActiveSec <= 0) {
        dmg = Math.round(dmg * 0.8);
      } else if (defender.spec.weaponType === 'wedge') {
        dmg = Math.round(dmg * 0.75);
      }
      dmg = Math.max(1, dmg);
      defender.hp = Math.max(0, defender.hp - dmg);
      defender.lastAttackerSlot = attacker.id;
      defender.lastAttackedAtSec = this.elapsedSec;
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
      const relSpeed = new THREE.Vector3(vA.x - vB.x, 0, vA.z - vB.z).length();
      const aDash = a.spec.weaponType === 'dash_ram' && this.elapsedSec <= a.dashActiveUntilSec && aFrontHit;
      const bDash = b.spec.weaponType === 'dash_ram' && this.elapsedSec <= b.dashActiveUntilSec && bFrontHit;

      if (aDash) {
        a.lastHitAtSec = this.elapsedSec;
        const dmg = a.spec.weaponDamage ?? 12;
        b.hp = Math.max(0, b.hp - dmg);
        a.damageDealt += dmg;
        a.aggressionHits += 1;
        b.body.applyImpulse({ x: dirAtoB.x * 260, y: 85, z: dirAtoB.z * 260 }, true);
        strongestEvent = { position: mid, energyJ: 4500, attacker: idA, defender: idB };
      } else if (bDash) {
        b.lastHitAtSec = this.elapsedSec;
        const dmg = b.spec.weaponDamage ?? 12;
        a.hp = Math.max(0, a.hp - dmg);
        b.damageDealt += dmg;
        b.aggressionHits += 1;
        a.body.applyImpulse({ x: -dirAtoB.x * 260, y: 85, z: -dirAtoB.z * 260 }, true);
        strongestEvent = { position: mid, energyJ: 4500, attacker: idB, defender: idA };
      } else if (relSpeed > 1.8) {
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

  private resolveRobotVsProp(id: SlotId, propIdx: number): ImpactEvent | null {
    const r = this.robots.get(id);
    const prop = this.props[propIdx];
    if (!r || !prop) return null;
    if (this.elapsedSec - r.lastHitAtSec < 0.15) return null;

    const pR = r.body.translation();
    const pP = prop.body.translation();
    const dir = new THREE.Vector3(pP.x - pR.x, 0, pP.z - pR.z).normalize();
    const wt = r.spec.weaponType;
    const isSpinner = wt === 'vert_spinner' || wt === 'horiz_spinner' || wt === 'lifter_spinner' || (wt === 'punch_drum' && r.punchActiveSec > 0);
    const e = isSpinner ? computeWeaponEnergyJ(r.spec.weaponInertiaKgM2, r.weaponRpm) : 0;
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

  private resolveRobotVsWall(id: SlotId): ImpactEvent | null {
    const r = this.robots.get(id);
    if (!r) return null;
    if (this.elapsedSec - r.lastHitAtSec < 0.2) return null;

    const lv = r.body.linvel();
    const speed = Math.hypot(lv.x, lv.z);
    const wt = r.spec.weaponType;
    const isSpinner = wt === 'vert_spinner' || wt === 'horiz_spinner' || wt === 'lifter_spinner' || (wt === 'punch_drum' && r.punchActiveSec > 0);
    const e = isSpinner ? computeWeaponEnergyJ(r.spec.weaponInertiaKgM2, r.weaponRpm) : 0;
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

  getSnapshot(id: SlotId): TransformSnapshot | null {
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
      wheelAngleR: r.wheelAngleRightRad,
    };
  }
}
