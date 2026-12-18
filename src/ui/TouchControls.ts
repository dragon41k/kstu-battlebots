import { InputManager } from '../input/InputManager';

export class TouchControls {
  private container = document.getElementById('touch-controls')!;
  private stickZone = document.getElementById('touch-stick-zone')!;
  private stickBase = document.getElementById('touch-stick-base')!;
  private stickKnob = document.getElementById('touch-stick-knob')!;
  private weaponBtn = document.getElementById('btn-touch-weapon')!;
  private latchBtn = document.getElementById('btn-touch-latch')!;
  private invertBtn = document.getElementById('btn-touch-invert')!;
  private selfRightBtn = document.getElementById('btn-touch-selfright');

  private input: InputManager;
  private stickPointerId: number | null = null;
  private weaponPointerId: number | null = null;
  private originX = 0;
  private originY = 0;
  private readonly maxRadius = 40;

  constructor(input: InputManager) {
    this.input = input;
    this.bindEvents();
  }

  isTouchDevice(): boolean {
    return (
      window.matchMedia('(pointer: coarse)').matches ||
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0 ||
      window.innerWidth <= 900
    );
  }

  setVisible(visible: boolean): void {
    const show = visible && this.isTouchDevice();
    this.container.classList.toggle('hidden', !show);
    if (!show) {
      this.resetStick();
      this.weaponPointerId = null;
      this.weaponBtn.classList.remove('pressed');
      this.input.setTouchWeaponHold(false);
    }
  }

  syncState(inverted: boolean, needsSelfRight = false): void {
    this.invertBtn.classList.toggle('active', inverted);
    this.latchBtn.classList.toggle('active', this.input.isWeaponLatched());
    this.selfRightBtn?.classList.toggle('active', needsSelfRight);
  }

  private resetStick(): void {
    this.stickPointerId = null;
    this.stickBase.classList.remove('active');
    this.stickBase.style.left = '';
    this.stickBase.style.top = '';
    this.stickBase.style.bottom = '';
    this.stickKnob.style.transform = 'translate(0px, 0px)';
    this.input.setTouchDrive(0, 0);
  }

  private placeDynamicStickOrigin(clientX: number, clientY: number): void {
    const half = (this.stickBase.offsetWidth || 96) / 2;
    const minX = half + 6;
    const maxX = Math.max(minX, window.innerWidth * 0.54 - half);
    const minY = 76 + half;
    const maxY = Math.max(minY, window.innerHeight - half - 6);
    this.originX = Math.min(maxX, Math.max(minX, clientX));
    this.originY = Math.min(maxY, Math.max(minY, clientY));
    this.stickBase.style.left = `${(this.originX - half).toFixed(1)}px`;
    this.stickBase.style.top = `${(this.originY - half).toFixed(1)}px`;
    this.stickBase.style.bottom = 'auto';
    this.stickBase.classList.add('active');
  }

  private updateStickFromPointer(clientX: number, clientY: number): void {
    let dx = clientX - this.originX;
    let dy = clientY - this.originY;
    const dist = Math.hypot(dx, dy);
    if (dist > this.maxRadius) {
      const scale = this.maxRadius / dist;
      dx *= scale;
      dy *= scale;
    }
    this.stickKnob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
    const nx = dx / this.maxRadius;
    const ny = dy / this.maxRadius;
    // Snap horizontal push to pure zero-throttle spin around vertical axis
    const pureSpinSnap = Math.abs(nx) > 0.32 && Math.abs(ny) < 0.35;
    const throttle = pureSpinSnap ? 0 : -ny;
    this.input.setTouchDrive(throttle, nx);
  }

  private bindEvents(): void {
    this.stickZone.addEventListener('pointerdown', (e) => {
      if (this.stickPointerId !== null) return;
      e.preventDefault();
      this.stickPointerId = e.pointerId;
      try {
        this.stickZone.setPointerCapture(e.pointerId);
      } catch {
        // ignore if unsupported
      }
      this.placeDynamicStickOrigin(e.clientX, e.clientY);
      this.updateStickFromPointer(e.clientX, e.clientY);
    });

    this.stickZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.stickPointerId) return;
      e.preventDefault();
      this.updateStickFromPointer(e.clientX, e.clientY);
    });

    const endStick = (e: PointerEvent) => {
      if (e.pointerId !== this.stickPointerId) return;
      this.resetStick();
    };
    this.stickZone.addEventListener('pointerup', endStick);
    this.stickZone.addEventListener('pointercancel', endStick);
    this.stickZone.addEventListener('lostpointercapture', () => this.resetStick());

    this.weaponBtn.addEventListener('pointerdown', (e) => {
      if (this.weaponPointerId !== null) return;
      e.preventDefault();
      this.weaponPointerId = e.pointerId;
      try {
        this.weaponBtn.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      this.weaponBtn.classList.add('pressed');
      this.input.setTouchWeaponHold(true);
    });

    const endWeapon = (e: PointerEvent) => {
      if (e.pointerId !== this.weaponPointerId) return;
      this.weaponPointerId = null;
      this.weaponBtn.classList.remove('pressed');
      this.input.setTouchWeaponHold(false);
    };
    this.weaponBtn.addEventListener('pointerup', endWeapon);
    this.weaponBtn.addEventListener('pointercancel', endWeapon);
    this.weaponBtn.addEventListener('lostpointercapture', () => {
      this.weaponPointerId = null;
      this.weaponBtn.classList.remove('pressed');
      this.input.setTouchWeaponHold(false);
    });

    this.latchBtn.addEventListener('click', () => {
      const latched = this.input.toggleWeaponLatch();
      this.latchBtn.classList.toggle('active', latched);
    });

    this.invertBtn.addEventListener('click', () => {
      const inv = this.input.toggleInvert();
      this.invertBtn.classList.toggle('active', inv);
    });

    this.selfRightBtn?.addEventListener('click', () => {
      this.input.triggerSelfRight();
    });
  }
}
