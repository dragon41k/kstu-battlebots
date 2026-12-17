import * as THREE from 'three';

interface SparkParticle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

export class EffectsManager {
  private particles: SparkParticle[] = [];
  private maxParticles = 320;
  private geometry: THREE.BufferGeometry;
  private positions: Float32Array;
  readonly points: THREE.Points;

  private flameParticles: SparkParticle[] = [];
  private maxFlames = 180;
  private flameGeo: THREE.BufferGeometry;
  private flamePositions: Float32Array;
  readonly flamePoints: THREE.Points;

  private audioCtx: AudioContext | null = null;
  private spinnerOsc: OscillatorNode | null = null;
  private spinnerGain: GainNode | null = null;
  private muted = false;

  constructor(scene: THREE.Scene) {
    this.positions = new Float32Array(this.maxParticles * 3);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));

    const mat = new THREE.PointsMaterial({
      color: 0xffb347,
      size: 0.09,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geometry, mat);
    this.points.frustumCulled = false;
    scene.add(this.points);

    this.flamePositions = new Float32Array(this.maxFlames * 3);
    this.flameGeo = new THREE.BufferGeometry();
    this.flameGeo.setAttribute('position', new THREE.BufferAttribute(this.flamePositions, 3));
    const flameMat = new THREE.PointsMaterial({
      color: 0xff5a1f,
      size: 0.28,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flamePoints = new THREE.Points(this.flameGeo, flameMat);
    this.flamePoints.frustumCulled = false;
    scene.add(this.flamePoints);
  }

  private ensureAudio(): void {
    if (this.muted || this.audioCtx) return;
    const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    this.audioCtx = new AudioCtor();

    this.spinnerOsc = this.audioCtx.createOscillator();
    this.spinnerGain = this.audioCtx.createGain();
    this.spinnerOsc.type = 'sawtooth';
    this.spinnerOsc.frequency.value = 60;
    this.spinnerGain.gain.value = 0;
    this.spinnerOsc.connect(this.spinnerGain);
    this.spinnerGain.connect(this.audioCtx.destination);
    this.spinnerOsc.start();
  }

  unlockAudio(): void {
    this.ensureAudio();
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.spinnerGain && this.audioCtx) {
      this.spinnerGain.gain.setTargetAtTime(0, this.audioCtx.currentTime, 0.04);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  spawnSparks(origin: THREE.Vector3, count = 24): void {
    for (let i = 0; i < count; i++) {
      if (this.particles.length >= this.maxParticles) {
        this.particles.shift();
      }
      const angle = Math.random() * Math.PI * 2;
      const speed = 2.0 + Math.random() * 6.5;
      this.particles.push({
        pos: origin.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.1, 0.08, (Math.random() - 0.5) * 0.1)),
        vel: new THREE.Vector3(Math.cos(angle) * speed, 1.5 + Math.random() * 4.5, Math.sin(angle) * speed),
        life: 0,
        maxLife: 0.25 + Math.random() * 0.35,
      });
    }
  }

  spawnFlameBurst(origin: THREE.Vector3, forward: THREE.Vector3): void {
    for (let i = 0; i < 10; i++) {
      if (this.flameParticles.length >= this.maxFlames) {
        this.flameParticles.shift();
      }
      const spreadX = (Math.random() - 0.5) * 0.75;
      const spreadZ = (Math.random() - 0.5) * 0.75;
      const speed = 5.2 + Math.random() * 4.2;
      this.flameParticles.push({
        pos: origin
          .clone()
          .addScaledVector(forward, 0.44)
          .add(new THREE.Vector3((Math.random() - 0.5) * 0.08, 0.11, (Math.random() - 0.5) * 0.08)),
        vel: new THREE.Vector3(
          forward.x * speed + spreadX,
          0.35 + Math.random() * 0.9,
          forward.z * speed + spreadZ,
        ),
        life: 0,
        maxLife: 0.22 + Math.random() * 0.16,
      });
    }
  }

  spawnDashBurst(origin: THREE.Vector3, forward: THREE.Vector3): void {
    for (let i = 0; i < 14; i++) {
      if (this.particles.length >= this.maxParticles) {
        this.particles.shift();
      }
      const back = forward.clone().negate();
      const spread = new THREE.Vector3(
        (Math.random() - 0.5) * 1.8,
        0.5 + Math.random() * 2.0,
        (Math.random() - 0.5) * 1.8,
      );
      this.particles.push({
        pos: origin.clone().addScaledVector(back, 0.32).add(new THREE.Vector3(0, 0.09, 0)),
        vel: back.multiplyScalar(3.5 + Math.random() * 3.5).add(spread),
        life: 0,
        maxLife: 0.18 + Math.random() * 0.2,
      });
    }
  }

  playImpactSound(energyJ: number): void {
    if (this.muted || !this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    const intensity = Math.min(1, Math.max(0.15, energyJ / 8000));

    const osc = this.audioCtx.createOscillator();
    const gain = this.audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(160 + intensity * 260, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.16);

    gain.gain.setValueAtTime(0.22 * intensity, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    osc.connect(gain);
    gain.connect(this.audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  playTone(freq: number, durationSec = 0.14): void {
    if (this.muted) return;
    this.ensureAudio();
    if (!this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    const osc = this.audioCtx.createOscillator();
    const gain = this.audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);
    osc.connect(gain);
    gain.connect(this.audioCtx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.01);
  }

  updateSpinnerHum(maxRpmRatio: number): void {
    if (!this.spinnerGain || !this.spinnerOsc || !this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    if (this.muted || maxRpmRatio < 0.03) {
      this.spinnerGain.gain.setTargetAtTime(0, now, 0.05);
      return;
    }
    this.spinnerOsc.frequency.setTargetAtTime(75 + maxRpmRatio * 290, now, 0.05);
    this.spinnerGain.gain.setTargetAtTime(0.015 + maxRpmRatio * 0.045, now, 0.06);
  }

  update(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vel.y -= 12.0 * dt;
      p.pos.addScaledVector(p.vel, dt);
      if (p.pos.y < 0.01) {
        p.pos.y = 0.01;
        p.vel.y *= -0.4;
      }
    }

    this.positions.fill(-999);
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      this.positions[i * 3] = p.pos.x;
      this.positions[i * 3 + 1] = p.pos.y;
      this.positions[i * 3 + 2] = p.pos.z;
    }
    this.geometry.attributes.position.needsUpdate = true;

    for (let i = this.flameParticles.length - 1; i >= 0; i--) {
      const p = this.flameParticles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.flameParticles.splice(i, 1);
        continue;
      }
      p.vel.y += 2.8 * dt;
      p.pos.addScaledVector(p.vel, dt);
    }

    this.flamePositions.fill(-999);
    for (let i = 0; i < this.flameParticles.length; i++) {
      const p = this.flameParticles[i];
      this.flamePositions[i * 3] = p.pos.x;
      this.flamePositions[i * 3 + 1] = p.pos.y;
      this.flamePositions[i * 3 + 2] = p.pos.z;
    }
    this.flameGeo.attributes.position.needsUpdate = true;
  }
}
