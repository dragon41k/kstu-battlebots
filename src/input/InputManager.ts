import { CalibrationConfig, ControlInput } from '../types';

const STORAGE_KEY = 'kstu_battlebots_calibration_v1';

export const DEFAULT_CALIBRATION: CalibrationConfig = {
  mixer: 'arcade',
  expo: 0.25,
  dualRate: 1.0,
  deadzone: 0.06,
  autoInvertOnFlip: false,
  mapping: {
    throttleAxis: 1,
    steerAxis: 0,
    weaponAxis: 2,
    invertSwitchButton: 4,
    failsafeButton: 5,
    reverseThrottle: true,
    reverseSteer: false,
    reverseWeapon: false,
  },
};

export interface GamepadDiagnostic {
  connected: boolean;
  name: string;
  axes: number[];
  buttons: boolean[];
}

export class InputManager {
  private keys = new Set<string>();
  private config: CalibrationConfig;
  private manualInvert = false;
  private manualFailsafe = false;
  private selfRightPending = false;
  private prevInvertBtn = false;
  private prevFailsafeBtn = false;
  private weaponLatch = false;
  private touchThrottle = 0;
  private touchSteer = 0;
  private touchWeaponHold = false;
  private hadGamepad = false;
  private disconnectFailsafe = false;

  onCameraHotkey?: (slot: number) => void;
  onResetTrainingHotkey?: () => void;
  onTapOutHotkey?: () => void;

  constructor() {
    this.config = this.loadConfig();
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('gamepaddisconnected', () => {
      if (this.hadGamepad) {
        this.disconnectFailsafe = true;
      }
    });
    window.addEventListener('gamepadconnected', () => {
      this.hadGamepad = true;
      this.disconnectFailsafe = false;
    });
  }

  private loadConfig(): CalibrationConfig {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<CalibrationConfig>;
        return {
          ...DEFAULT_CALIBRATION,
          ...parsed,
          mapping: { ...DEFAULT_CALIBRATION.mapping, ...(parsed.mapping ?? {}) },
        };
      }
    } catch {
      // ignore invalid storage
    }
    return structuredClone(DEFAULT_CALIBRATION);
  }

  getConfig(): CalibrationConfig {
    return this.config;
  }

  setConfig(next: CalibrationConfig): void {
    this.config = next;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  }

  resetConfig(): void {
    this.setConfig(structuredClone(DEFAULT_CALIBRATION));
  }

  clearDisconnectFailsafe(): void {
    this.disconnectFailsafe = false;
    this.manualFailsafe = false;
    this.touchThrottle = 0;
    this.touchSteer = 0;
    this.touchWeaponHold = false;
    this.weaponLatch = false;
    this.selfRightPending = false;
  }

  triggerSelfRight(): void {
    this.selfRightPending = true;
  }

  setTouchDrive(throttle: number, steer: number): void {
    this.touchThrottle = Math.max(-1, Math.min(1, throttle));
    this.touchSteer = Math.max(-1, Math.min(1, steer));
  }

  setTouchWeaponHold(active: boolean): void {
    this.touchWeaponHold = active;
  }

  toggleWeaponLatch(): boolean {
    this.weaponLatch = !this.weaponLatch;
    return this.weaponLatch;
  }

  isWeaponLatched(): boolean {
    return this.weaponLatch;
  }

  toggleInvert(): boolean {
    this.manualInvert = !this.manualInvert;
    return this.manualInvert;
  }

  toggleFailsafe(): boolean {
    this.manualFailsafe = !this.manualFailsafe;
    if (!this.manualFailsafe) {
      this.disconnectFailsafe = false;
    }
    return this.manualFailsafe;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) {
      return;
    }
    const code = e.code;
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) {
      e.preventDefault();
    }
    if (!this.keys.has(code)) {
      if (code === 'KeyI') this.toggleInvert();
      if (code === 'KeyF') this.toggleFailsafe();
      if (code === 'KeyE') this.weaponLatch = !this.weaponLatch;
      if (code === 'KeyV') this.triggerSelfRight();
      if (code === 'KeyR') this.onResetTrainingHotkey?.();
      if (code === 'KeyQ') this.onTapOutHotkey?.();
      if (code.startsWith('Digit')) {
        const n = Number(code.slice(5));
        if (n >= 1 && n <= 6) this.onCameraHotkey?.(n);
      }
    }
    this.keys.add(code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private shapeAxis(raw: number): number {
    const dz = this.config.deadzone;
    if (Math.abs(raw) < dz) return 0;
    const norm = (Math.abs(raw) - dz) / (1 - dz);
    const signed = Math.sign(raw) * Math.min(1, norm);
    const expo = this.config.expo;
    const curved = (1 - expo) * signed + expo * signed * signed * signed;
    return curved * this.config.dualRate;
  }

  getDiagnostic(): GamepadDiagnostic {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = Array.from(pads).find((p) => p && p.connected) ?? null;
    if (!pad) {
      return { connected: false, name: 'Пульт / геймпад не обнаружен', axes: [], buttons: [] };
    }
    this.hadGamepad = true;
    return {
      connected: true,
      name: pad.id,
      axes: Array.from(pad.axes),
      buttons: pad.buttons.map((b) => b.pressed),
    };
  }

  poll(robotIsInverted: boolean): ControlInput {
    // Keyboard baseline
    let kbThrottle = 0;
    let kbSteer = 0;
    let kbStrafe = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) kbThrottle += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) kbThrottle -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kbSteer += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kbSteer -= 1;
    if (this.keys.has('KeyZ')) kbStrafe -= 1;
    if (this.keys.has('KeyC')) kbStrafe += 1;

    let kbWeapon = this.weaponLatch ? 1 : 0;
    if (this.keys.has('Space') || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) {
      kbWeapon = 1;
    }

    // Gamepad / RC Transmitter over USB HID
    const diag = this.getDiagnostic();
    let gpThrottle = 0;
    let gpSteer = 0;
    let gpWeapon = 0;

    if (diag.connected) {
      const m = this.config.mapping;
      const rawT = diag.axes[m.throttleAxis] ?? 0;
      const rawS = diag.axes[m.steerAxis] ?? 0;
      const rawW = diag.axes[m.weaponAxis] ?? -1;

      const tVal = this.shapeAxis(m.reverseThrottle ? -rawT : rawT);
      const sVal = this.shapeAxis(m.reverseSteer ? -rawS : rawS);

      if (this.config.mixer === 'tank') {
        // Left stick Y = left tread, Right stick Y (mapped via steerAxis) = right tread
        gpThrottle = (tVal + sVal) * 0.5;
        gpSteer = (tVal - sVal) * 0.85;
      } else {
        gpThrottle = tVal;
        gpSteer = sVal;
      }

      // RC sliders/switches often range -1..+1 -> map to 0..1; standard trigger/button also supported
      const wSigned = m.reverseWeapon ? -rawW : rawW;
      gpWeapon = Math.max(0, Math.min(1, (wSigned + 1) * 0.5));
      if (diag.buttons[0] || diag.buttons[7]) gpWeapon = 1;

      const invBtn = Boolean(diag.buttons[m.invertSwitchButton]);
      if (invBtn && !this.prevInvertBtn) this.toggleInvert();
      this.prevInvertBtn = invBtn;

      const fsBtn = Boolean(diag.buttons[m.failsafeButton]);
      if (fsBtn && !this.prevFailsafeBtn) this.toggleFailsafe();
      this.prevFailsafeBtn = fsBtn;
    }

    const touchActive = Math.abs(this.touchThrottle) > 0.02 || Math.abs(this.touchSteer) > 0.02;
    const tThrottle = this.shapeAxis(this.touchThrottle);
    const tSteer = this.shapeAxis(this.touchSteer);

    const throttle =
      Math.abs(gpThrottle) > 0.02
        ? gpThrottle
        : touchActive
          ? tThrottle
          : kbThrottle * this.config.dualRate;
    const steer =
      Math.abs(gpSteer) > 0.02
        ? gpSteer
        : touchActive
          ? tSteer
          : kbSteer * this.config.dualRate;
    const touchWeapon = this.touchWeaponHold ? 1 : 0;
    const weapon = Math.max(gpWeapon, kbWeapon, touchWeapon);

    const effectiveInvert = this.config.autoInvertOnFlip ? (robotIsInverted !== this.manualInvert) : this.manualInvert;
    const selfRight = this.selfRightPending;
    this.selfRightPending = false;

    return {
      throttle,
      steer,
      strafe: kbStrafe * this.config.dualRate,
      weapon,
      invertDrive: effectiveInvert,
      failsafe: this.manualFailsafe || this.disconnectFailsafe,
      selfRight,
    };
  }
}
