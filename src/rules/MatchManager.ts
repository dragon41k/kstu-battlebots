import * as THREE from 'three';
import { PhysicsRobot, PhysicsWorld } from '../physics/PhysicsWorld';
import { computeWeaponEnergyJ } from '../robot/RobotCatalog';
import {
  GameMode,
  JudgeBreakdown,
  MatchHudState,
  MatchResult,
  RobotTelemetry,
} from '../types';

const MATCH_DURATION_SEC = 180; // Rule 6.4: 3 minutes clean time
const KO_THRESHOLD_SEC = 10;    // Rule 7.1: 10s count for immobilization
const PIN_LIMIT_SEC = 10;       // Rule 7.2: max 10s pin

export class MatchManager {
  private mode: GameMode = 'training';
  private phase: MatchHudState['phase'] = 'menu';
  private countdownTimer = 3.0;
  private lastCountdownInt = 4;
  private remainingSec = MATCH_DURATION_SEC;

  private immobilizedSec = { red: 0, blue: 0 };
  private controlSec = { red: 0, blue: 0 };
  private pinHolder: 'red' | 'blue' | null = null;
  private pinSec = 0;
  private pinWarnings = { red: 0, blue: 0 };
  private pinWarnedThisHold = false;
  private result: MatchResult | null = null;

  onTone?: (freq: number, dur?: number) => void;

  start(mode: GameMode): void {
    this.mode = mode;
    this.remainingSec = MATCH_DURATION_SEC;
    this.immobilizedSec = { red: 0, blue: 0 };
    this.controlSec = { red: 0, blue: 0 };
    this.pinHolder = null;
    this.pinSec = 0;
    this.pinWarnings = { red: 0, blue: 0 };
    this.pinWarnedThisHold = false;
    this.result = null;

    if (mode === 'training') {
      this.phase = 'fighting';
      this.countdownTimer = 0;
    } else {
      this.phase = 'countdown';
      this.countdownTimer = 3.0;
      this.lastCountdownInt = 4;
    }
  }

  stopToMenu(): void {
    this.phase = 'menu';
    this.result = null;
  }

  getPhase(): MatchHudState['phase'] {
    return this.phase;
  }

  isWeaponAllowed(): boolean {
    // Rule 6.2: weapon may not spin up before "Старт"
    return this.phase === 'fighting';
  }

  isDriveAllowed(): boolean {
    return this.phase === 'fighting';
  }

  tapOut(quitter: 'red' | 'blue'): void {
    if (this.phase !== 'fighting' && this.phase !== 'countdown') return;
    const winner = quitter === 'red' ? 'blue' : 'red';
    this.finishMatch({
      winner,
      reason: quitter === 'red' ? 'Сдача Красного угла (п. 7.3)' : 'Сдача Синего угла (п. 7.3)',
    });
  }

  private finishMatch(res: MatchResult): void {
    this.phase = 'finished';
    this.result = res;
    this.onTone?.(220, 0.35);
  }

  update(dt: number, physics: PhysicsWorld): MatchHudState {
    const red = physics.getRobot('red');
    const blue = physics.getRobot('blue');

    if (this.phase === 'countdown') {
      this.countdownTimer -= dt;
      const ceilSec = Math.ceil(this.countdownTimer);
      if (ceilSec < this.lastCountdownInt && ceilSec >= 1) {
        this.lastCountdownInt = ceilSec;
        this.onTone?.(540, 0.1);
      }
      if (this.countdownTimer <= 0) {
        this.countdownTimer = 0;
        this.phase = 'fighting';
        this.onTone?.(880, 0.25);
      }
    } else if (this.phase === 'fighting' && this.mode !== 'training') {
      this.remainingSec = Math.max(0, this.remainingSec - dt);

      if (red && blue) {
        this.trackImmobilization(dt, red, blue);
        this.trackPinAndControl(dt, red, blue);

        if (red.hp <= 0) {
          this.finishMatch({ winner: 'blue', reason: 'Критические повреждения Красного (KO)' });
        } else if (blue.hp <= 0) {
          this.finishMatch({ winner: 'red', reason: 'Критические повреждения Синего (KO)' });
        } else if (this.immobilizedSec.red >= KO_THRESHOLD_SEC) {
          this.finishMatch({ winner: 'blue', reason: 'Нокаут: Красный обездвижен 10 с (п. 7.1)' });
        } else if (this.immobilizedSec.blue >= KO_THRESHOLD_SEC) {
          this.finishMatch({ winner: 'red', reason: 'Нокаут: Синий обездвижен 10 с (п. 7.1)' });
        } else if (this.remainingSec <= 0) {
          this.finishByJudges(red, blue);
        }
      }
    }

    return this.buildHudState(red, blue);
  }

  private trackImmobilization(dt: number, red: PhysicsRobot, blue: PhysicsRobot): void {
    for (const r of [red, blue]) {
      const lv = r.body.linvel();
      const av = r.body.angvel();
      const speed = Math.hypot(lv.x, lv.z) + Math.abs(av.y) * 0.2;
      if (speed < 0.08 && !r.failsafe) {
        this.immobilizedSec[r.id] += dt;
      } else if (speed > 0.22) {
        this.immobilizedSec[r.id] = Math.max(0, this.immobilizedSec[r.id] - dt * 2.5);
      }
    }
  }

  private trackPinAndControl(dt: number, red: PhysicsRobot, blue: PhysicsRobot): void {
    const pR = red.body.translation();
    const pB = blue.body.translation();
    const posR = new THREE.Vector3(pR.x, 0, pR.z);
    const posB = new THREE.Vector3(pB.x, 0, pB.z);
    const dist = posR.distanceTo(posB);

    // Center control bonus
    if (posR.length() < posB.length()) {
      this.controlSec.red += dt * 0.4;
    } else {
      this.controlSec.blue += dt * 0.4;
    }

    const rNearWall = Math.max(Math.abs(posR.x), Math.abs(posR.z)) > 3.25;
    const bNearWall = Math.max(Math.abs(posB.x), Math.abs(posB.z)) > 3.25;

    if (dist < 1.05 && (rNearWall || bNearWall)) {
      const holder: 'red' | 'blue' = bNearWall && !rNearWall ? 'red' : rNearWall && !bNearWall ? 'blue' : posR.length() < posB.length() ? 'red' : 'blue';
      if (this.pinHolder === holder) {
        this.pinSec += dt;
      } else {
        this.pinHolder = holder;
        this.pinSec = dt;
        this.pinWarnedThisHold = false;
      }
      this.controlSec[holder] += dt;

      if (this.pinSec >= PIN_LIMIT_SEC && !this.pinWarnedThisHold) {
        this.pinWarnedThisHold = true;
        this.pinWarnings[holder] += 1;
        this.onTone?.(350, 0.2);
        if (this.pinWarnings[holder] >= 2) {
          const winner = holder === 'red' ? 'blue' : 'red';
          this.finishMatch({
            winner,
            reason: `Дисквалификация за повторный отказ отпустить соперника (п. 7.2)`,
          });
        }
      }
    } else {
      this.pinHolder = null;
      this.pinSec = 0;
      this.pinWarnedThisHold = false;
    }
  }

  private finishByJudges(red: PhysicsRobot, blue: PhysicsRobot): void {
    // Rule 7.5: 3 independent judges, each splits 9 points (Damage 4, Control 3, Aggression 2) = 27 total
    const totalDmg = Math.max(1, red.damageDealt + blue.damageDealt);
    const totalCtrl = Math.max(1, this.controlSec.red + this.controlSec.blue);
    const totalAgg = Math.max(1, red.aggressionHits + blue.aggressionHits + 2);

    const redDmgRatio = red.damageDealt / totalDmg;
    const redCtrlRatio = this.controlSec.red / totalCtrl;
    const redAggRatio = (red.aggressionHits + 1) / totalAgg;

    const split = (ratio: number, maxPts: number, jitter: number): [number, number] => {
      const clamped = THREE.MathUtils.clamp(ratio + jitter, 0, 1);
      const rPts = Math.round(clamped * maxPts);
      return [rPts, maxPts - rPts];
    };

    const judges: JudgeBreakdown[] = [1, 2, 3].map((judgeIndex) => {
      const bias = (judgeIndex - 2) * 0.04;
      const [rD, bD] = split(redDmgRatio, 4, bias);
      const [rC, bC] = split(redCtrlRatio, 3, -bias * 0.5);
      const [rA, bA] = split(redAggRatio, 2, bias * 0.5);
      return {
        judgeIndex,
        redDamage: rD,
        blueDamage: bD,
        redControl: rC,
        blueControl: bC,
        redAggression: rA,
        blueAggression: bA,
      };
    });

    const redTotal = judges.reduce((s, j) => s + j.redDamage + j.redControl + j.redAggression, 0);
    const blueTotal = judges.reduce((s, j) => s + j.blueDamage + j.blueControl + j.blueAggression, 0);
    const winner = redTotal > blueTotal ? 'red' : blueTotal > redTotal ? 'blue' : 'draw';

    this.finishMatch({
      winner,
      reason: `Решение судей по истечении 3:00 (п. 7.5): ${redTotal} — ${blueTotal} из 27`,
      judges,
      redTotal,
      blueTotal,
    });
  }

  private toTelemetry(id: 'red' | 'blue', r?: PhysicsRobot): RobotTelemetry {
    if (!r) {
      return {
        id,
        name: id === 'red' ? 'Красный' : 'Синий',
        hp: 100,
        maxHp: 100,
        speedMps: 0,
        weaponRpm: 0,
        weaponMaxRpm: 0,
        weaponEnergyJ: 0,
        weaponActive: false,
        inverted: false,
        failsafe: false,
        immobilizedSec: 0,
        pinningSec: 0,
        damageDealt: 0,
        controlSec: 0,
        aggressionHits: 0,
      };
    }
    const lv = r.body.linvel();
    const speedMps = Math.hypot(lv.x, lv.z);
    const energyJ = computeWeaponEnergyJ(r.spec.weaponInertiaKgM2, r.weaponRpm);
    return {
      id,
      name: r.spec.name,
      hp: r.hp,
      maxHp: r.spec.maxHp,
      speedMps,
      weaponRpm: Math.round(r.weaponRpm),
      weaponMaxRpm: r.spec.weaponMaxRpm,
      weaponEnergyJ: Math.round(energyJ),
      weaponActive: r.weaponRpm > 200 || r.weaponLiftRad > 0.05,
      inverted: r.inverted,
      failsafe: r.failsafe,
      immobilizedSec: this.immobilizedSec[id],
      pinningSec: this.pinHolder === id ? this.pinSec : 0,
      damageDealt: r.damageDealt,
      controlSec: this.controlSec[id],
      aggressionHits: r.aggressionHits,
    };
  }

  private buildHudState(red?: PhysicsRobot, blue?: PhysicsRobot): MatchHudState {
    const koTarget: 'red' | 'blue' | null =
      this.immobilizedSec.red >= 2.5
        ? 'red'
        : this.immobilizedSec.blue >= 2.5
          ? 'blue'
          : null;
    const koCountdownSec = koTarget
      ? Math.max(0, KO_THRESHOLD_SEC - this.immobilizedSec[koTarget])
      : 0;

    return {
      phase: this.phase,
      mode: this.mode,
      signalLight:
        this.phase === 'fighting'
          ? 'green'
          : this.phase === 'countdown'
            ? 'yellow'
            : 'red',
      countdownValue: Math.ceil(this.countdownTimer),
      remainingSec: this.remainingSec,
      koTarget,
      koCountdownSec,
      pinHolder: this.pinHolder,
      pinSec: this.pinSec,
      pinWarnings: { ...this.pinWarnings },
      red: this.toTelemetry('red', red),
      blue: this.toTelemetry('blue', blue),
      result: this.result,
    };
  }
}
