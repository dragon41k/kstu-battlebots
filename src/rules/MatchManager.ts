import * as THREE from 'three';
import { PhysicsRobot, PhysicsWorld } from '../physics/PhysicsWorld';
import { computeWeaponEnergyJ } from '../robot/RobotCatalog';
import {
  ALL_SLOTS,
  GameMode,
  getSlotTeam,
  isTeamFormat,
  JudgeBreakdown,
  MatchFormat,
  MatchHudState,
  MatchResult,
  RobotTelemetry,
  SLOT_LABELS,
  SlotId,
  TeamId,
} from '../types';

const MATCH_DURATION_SEC = 180; // Rule 6.4: 3 minutes clean time
const KO_THRESHOLD_SEC = 10;    // Rule 7.1: 10s count for immobilization
const PIN_LIMIT_SEC = 10;       // Rule 7.2: max 10s pin

function emptySlotRecord<T>(val: T): Record<SlotId, T> {
  return { red: val, blue: val, green: val, yellow: val, purple: val, cyan: val };
}

export class MatchManager {
  private mode: GameMode = 'training';
  private matchFormat: MatchFormat = 'ffa';
  private phase: MatchHudState['phase'] = 'menu';
  private activeSlots: SlotId[] = ['red'];
  private countdownTimer = 3.0;
  private lastCountdownInt = 4;
  private remainingSec = MATCH_DURATION_SEC;

  private immobilizedSec: Record<SlotId, number> = emptySlotRecord(0);
  private controlSec: Record<SlotId, number> = emptySlotRecord(0);
  private eliminated: Record<SlotId, boolean> = emptySlotRecord(false);
  private pinHolder: SlotId | null = null;
  private pinSec = 0;
  private pinWarnings: Record<SlotId, number> = emptySlotRecord(0);
  private pinWarnedThisHold = false;
  private result: MatchResult | null = null;

  onTone?: (freq: number, dur?: number) => void;

  start(
    mode: GameMode,
    activeSlots: SlotId[] = ['red', 'blue'],
    matchFormat: MatchFormat = 'ffa',
  ): void {
    this.mode = mode;
    this.matchFormat = matchFormat;
    this.activeSlots = [...activeSlots];
    this.remainingSec = MATCH_DURATION_SEC;
    this.immobilizedSec = emptySlotRecord(0);
    this.controlSec = emptySlotRecord(0);
    this.eliminated = emptySlotRecord(false);
    this.pinHolder = null;
    this.pinSec = 0;
    this.pinWarnings = emptySlotRecord(0);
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
    return this.phase === 'fighting';
  }

  isDriveAllowed(): boolean {
    return this.phase === 'fighting';
  }

  tapOut(quitter: SlotId, physics?: PhysicsWorld): void {
    if (this.phase !== 'fighting' && this.phase !== 'countdown') return;
    if (this.activeSlots.length <= 2) {
      const winner = this.activeSlots.find((s) => s !== quitter) ?? 'blue';
      this.finishMatch({
        winner,
        reason: `Сдача угла «${SLOT_LABELS[quitter]}» (п. 7.3)`,
      });
    } else {
      this.eliminated[quitter] = true;
      const r = physics?.getRobot(quitter);
      if (r) r.hp = 0;
      this.onTone?.(300, 0.2);
    }
  }

  private finishMatch(res: MatchResult): void {
    this.phase = 'finished';
    this.result = res;
    this.onTone?.(220, 0.35);
  }

  update(dt: number, physics: PhysicsWorld, arenaHalfSize = 4.0): MatchHudState {
    const activeRobots = this.activeSlots
      .map((s) => physics.getRobot(s))
      .filter((r): r is PhysicsRobot => Boolean(r));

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
    } else if (this.phase === 'fighting' && this.mode !== 'training' && activeRobots.length >= 2) {
      this.remainingSec = Math.max(0, this.remainingSec - dt);

      this.trackImmobilization(dt, activeRobots);
      this.trackPinAndControl(dt, activeRobots, arenaHalfSize);

      const teamMode = isTeamFormat(this.matchFormat);

      // Eliminate KO'd robots
      for (const r of activeRobots) {
        if (this.eliminated[r.id]) continue;
        if (r.hp <= 0 || this.immobilizedSec[r.id] >= KO_THRESHOLD_SEC) {
          this.eliminated[r.id] = true;
          r.hp = 0;
          if (!teamMode && this.activeSlots.length === 2) {
            const winner = this.activeSlots.find((s) => s !== r.id) ?? 'red';
            const reason =
              this.immobilizedSec[r.id] >= KO_THRESHOLD_SEC
                ? `Нокаут: ${SLOT_LABELS[r.id]} обездвижен 10 с (п. 7.1)`
                : `Критические повреждения (${SLOT_LABELS[r.id]}, KO)`;
            this.finishMatch({ winner, reason });
            break;
          }
        }
      }

      if (this.phase === 'fighting' && teamMode) {
        const alive = activeRobots.filter((r) => !this.eliminated[r.id]);
        const aliveA = alive.filter((r) => getSlotTeam(r.id) === 'A');
        const aliveB = alive.filter((r) => getSlotTeam(r.id) === 'B');
        if (aliveA.length === 0 && aliveB.length === 0) {
          this.finishMatch({ winner: 'draw', reason: 'Обе команды выбыли одновременно' });
        } else if (aliveB.length === 0) {
          this.finishMatch({
            winner: aliveA[0].id,
            winnerTeam: 'A',
            reason: `Победа Команды А (Красные/Зелёные/Фиолетовые) — все соперники выведены из строя!`,
          });
        } else if (aliveA.length === 0) {
          this.finishMatch({
            winner: aliveB[0].id,
            winnerTeam: 'B',
            reason: `Победа Команды Б (Синие/Жёлтые/Бирюзовые) — все соперники выведены из строя!`,
          });
        } else if (this.remainingSec <= 0) {
          this.finishTeamByPoints(activeRobots);
        }
      } else if (this.phase === 'fighting' && this.activeSlots.length > 2) {
        const alive = activeRobots.filter((r) => !this.eliminated[r.id]);
        if (alive.length === 1) {
          this.finishMatch({
            winner: alive[0].id,
            reason: `Последний уцелевший робот: ${alive[0].spec.name} (${SLOT_LABELS[alive[0].id]})`,
          });
        } else if (alive.length === 0) {
          this.finishMatch({ winner: 'draw', reason: 'Все роботы выбыли одновременно' });
        } else if (this.remainingSec <= 0) {
          this.finishRumbleByPoints(alive);
        }
      } else if (this.phase === 'fighting' && this.remainingSec <= 0 && activeRobots.length === 2) {
        const red = physics.getRobot(this.activeSlots[0]);
        const blue = physics.getRobot(this.activeSlots[1]);
        if (red && blue) {
          this.finishByJudges(red, blue);
        }
      }
    }

    return this.buildHudState(physics);
  }

  private trackImmobilization(dt: number, robots: PhysicsRobot[]): void {
    for (const r of robots) {
      if (this.eliminated[r.id]) continue;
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

  private trackPinAndControl(dt: number, robots: PhysicsRobot[], arenaHalfSize = 4.0): void {
    const alive = robots.filter((r) => !this.eliminated[r.id]);
    if (alive.length < 2) return;

    // Center control bonus to robot closest to center
    let centerWinner = alive[0];
    let minCenterDist = Infinity;
    for (const r of alive) {
      const p = r.body.translation();
      const d = Math.hypot(p.x, p.z);
      if (d < minCenterDist) {
        minCenterDist = d;
        centerWinner = r;
      }
    }
    this.controlSec[centerWinner.id] += dt * 0.4;

    const wallLimit = Math.max(3.2, arenaHalfSize - 0.75);
    const teamMode = isTeamFormat(this.matchFormat);

    // Check pairwise wall pinning
    let foundPinHolder: SlotId | null = null;
    for (let i = 0; i < alive.length && !foundPinHolder; i++) {
      for (let j = i + 1; j < alive.length && !foundPinHolder; j++) {
        const a = alive[i];
        const b = alive[j];
        if (teamMode && getSlotTeam(a.id) === getSlotTeam(b.id)) continue;
        const pA = a.body.translation();
        const pB = b.body.translation();
        const posA = new THREE.Vector3(pA.x, 0, pA.z);
        const posB = new THREE.Vector3(pB.x, 0, pB.z);
        if (posA.distanceTo(posB) < 1.05) {
          const aWall = Math.max(Math.abs(posA.x), Math.abs(posA.z)) > wallLimit;
          const bWall = Math.max(Math.abs(posB.x), Math.abs(posB.z)) > wallLimit;
          if (aWall || bWall) {
            foundPinHolder =
              bWall && !aWall ? a.id : aWall && !bWall ? b.id : posA.length() < posB.length() ? a.id : b.id;
          }
        }
      }
    }

    if (foundPinHolder) {
      if (this.pinHolder === foundPinHolder) {
        this.pinSec += dt;
      } else {
        this.pinHolder = foundPinHolder;
        this.pinSec = dt;
        this.pinWarnedThisHold = false;
      }
      this.controlSec[foundPinHolder] += dt;

      if (this.pinSec >= PIN_LIMIT_SEC && !this.pinWarnedThisHold) {
        this.pinWarnedThisHold = true;
        this.pinWarnings[foundPinHolder] += 1;
        this.onTone?.(350, 0.2);
        if (this.pinWarnings[foundPinHolder] >= 2) {
          if (this.activeSlots.length === 2) {
            const winner = this.activeSlots.find((s) => s !== foundPinHolder) ?? 'red';
            this.finishMatch({
              winner,
              reason: `Дисквалификация (${SLOT_LABELS[foundPinHolder]}) за повторный отказ отпустить соперника (п. 7.2)`,
            });
          } else {
            this.eliminated[foundPinHolder] = true;
            const r = robots.find((x) => x.id === foundPinHolder);
            if (r) r.hp = 0;
          }
        }
      }
    } else {
      this.pinHolder = null;
      this.pinSec = 0;
      this.pinWarnedThisHold = false;
    }
  }

  private finishTeamByPoints(allRobots: PhysicsRobot[]): void {
    let scoreA = 0;
    let scoreB = 0;
    for (const r of allRobots) {
      const pts = Math.round(r.damageDealt * 2 + this.controlSec[r.id] + (this.eliminated[r.id] ? 0 : r.hp * 0.5) + r.aggressionHits * 3);
      if (getSlotTeam(r.id) === 'A') scoreA += pts;
      else scoreB += pts;
    }
    if (scoreA === scoreB) {
      this.finishMatch({
        winner: 'draw',
        reason: `Ничья команд (3:00): Команда А ${scoreA} — Команда Б ${scoreB}`,
      });
      return;
    }
    const winnerTeam: TeamId = scoreA > scoreB ? 'A' : 'B';
    const winnerSlot =
      allRobots.find((r) => !this.eliminated[r.id] && getSlotTeam(r.id) === winnerTeam)?.id ??
      (winnerTeam === 'A' ? 'red' : 'blue');
    this.finishMatch({
      winner: winnerSlot,
      winnerTeam,
      reason: `Решение судей команд (3:00): Команда А (${scoreA}) — Команда Б (${scoreB})`,
    });
  }

  private finishRumbleByPoints(alive: PhysicsRobot[]): void {
    const scored = alive
      .map((r) => ({
        robot: r,
        score: Math.round(r.damageDealt * 2 + this.controlSec[r.id] + r.hp * 0.5 + r.aggressionHits * 3),
      }))
      .sort((a, b) => b.score - a.score);

    const summary = scored
      .map((s) => `${s.robot.spec.name} (${SLOT_LABELS[s.robot.id]}): ${s.score}`)
      .join(' · ');

    this.finishMatch({
      winner: scored[0].robot.id,
      reason: `Решение судей Rumble (3:00): ${summary}`,
    });
  }

  private finishByJudges(red: PhysicsRobot, blue: PhysicsRobot): void {
    const totalDmg = Math.max(1, red.damageDealt + blue.damageDealt);
    const totalCtrl = Math.max(1, this.controlSec[red.id] + this.controlSec[blue.id]);
    const totalAgg = Math.max(1, red.aggressionHits + blue.aggressionHits + 2);

    const redDmgRatio = red.damageDealt / totalDmg;
    const redCtrlRatio = this.controlSec[red.id] / totalCtrl;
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
    const winner = redTotal > blueTotal ? red.id : blueTotal > redTotal ? blue.id : 'draw';

    this.finishMatch({
      winner,
      reason: `Решение судей по истечении 3:00 (п. 7.5): ${redTotal} — ${blueTotal} из 27`,
      judges,
      redTotal,
      blueTotal,
    });
  }

  private toTelemetry(id: SlotId, r?: PhysicsRobot): RobotTelemetry {
    if (!r) {
      return {
        id,
        name: SLOT_LABELS[id],
        hp: 100,
        maxHp: 100,
        speedMps: 0,
        weaponRpm: 0,
        weaponMaxRpm: 0,
        weaponEnergyJ: 0,
        weaponActive: false,
        inverted: false,
        failsafe: false,
        eliminated: this.eliminated[id],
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
      weaponActive: r.weaponRpm > 200 || r.weaponLiftRad > 0.05 || r.flamethrowerActive,
      inverted: r.inverted,
      failsafe: r.failsafe,
      eliminated: this.eliminated[id],
      immobilizedSec: this.immobilizedSec[id],
      pinningSec: this.pinHolder === id ? this.pinSec : 0,
      damageDealt: r.damageDealt,
      controlSec: this.controlSec[id],
      aggressionHits: r.aggressionHits,
    };
  }

  private buildHudState(physics: PhysicsWorld): MatchHudState {
    let koTarget: SlotId | null = null;
    let maxImmob = 2.5;
    for (const slot of this.activeSlots) {
      if (!this.eliminated[slot] && this.immobilizedSec[slot] >= maxImmob) {
        maxImmob = this.immobilizedSec[slot];
        koTarget = slot;
      }
    }
    const koCountdownSec = koTarget ? Math.max(0, KO_THRESHOLD_SEC - this.immobilizedSec[koTarget]) : 0;

    const robots: Partial<Record<SlotId, RobotTelemetry>> = {};
    for (const slot of ALL_SLOTS) {
      if (this.activeSlots.includes(slot)) {
        robots[slot] = this.toTelemetry(slot, physics.getRobot(slot));
      }
    }

    return {
      phase: this.phase,
      mode: this.mode,
      matchFormat: this.matchFormat,
      signalLight:
        this.phase === 'fighting'
          ? 'green'
          : this.phase === 'countdown'
            ? 'yellow'
            : 'red',
      countdownValue: Math.ceil(this.countdownTimer),
      remainingSec: this.remainingSec,
      activeSlots: [...this.activeSlots],
      koTarget,
      koCountdownSec,
      pinHolder: this.pinHolder,
      pinSec: this.pinSec,
      pinWarnings: { ...this.pinWarnings },
      robots,
      result: this.result,
    };
  }
}
