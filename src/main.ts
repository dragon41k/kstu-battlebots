import * as THREE from 'three';
import './style.css';
import { BotAI } from './ai/BotAI';
import { buildKstuArena } from './arena/KstuArena';
import { CameraRig } from './camera/CameraRig';
import { EffectsManager } from './fx/EffectsManager';
import { InputManager } from './input/InputManager';
import { MultiplayerClient } from './net/MultiplayerClient';
import { PhysicsWorld } from './physics/PhysicsWorld';
import {
  LoadedRobotModel,
  loadCustomRobotFile,
  loadPropGlb,
  loadRobotModelFromUrl,
} from './robot/ModelLoader';
import { getRobotSpecById, ROBOT_CATALOG } from './robot/RobotCatalog';
import { MatchManager } from './rules/MatchManager';
import {
  CameraMode,
  ControlInput,
  GameMode,
  MatchHudState,
  NetStatePacket,
  RobotSpec,
  TransformSnapshot,
} from './types';
import { UIManager } from './ui/UIManager';

interface VisualRobot {
  wrapper: THREE.Group;
  model: LoadedRobotModel;
  spec: RobotSpec;
}

class SimulatorApp {
  private scene = new THREE.Scene();
  private renderer: THREE.WebGLRenderer;
  private cameraRig: CameraRig;
  private fx: EffectsManager;
  private input = new InputManager();
  private physics = new PhysicsWorld();
  private match = new MatchManager();
  private botAI = new BotAI();
  private ui!: UIManager;
  private mp!: MultiplayerClient;

  private arenaSignal!: { setState: (s: 'red' | 'yellow' | 'green') => void };
  private mode: GameMode = 'training';
  private playerSpec: RobotSpec = structuredClone(ROBOT_CATALOG[0]);
  private opponentSpec: RobotSpec = structuredClone(ROBOT_CATALOG[1]);
  private customModelFile: File | null = null;

  private visuals: { red?: VisualRobot; blue?: VisualRobot } = {};
  private remoteGuestInput: ControlInput = {
    throttle: 0,
    steer: 0,
    weapon: 0,
    invertDrive: false,
    failsafe: false,
  };
  private latestRemoteState: NetStatePacket | null = null;
  private netSendTimer = 0;
  private netSeq = 0;
  private lastTime = performance.now();

  async boot(): Promise<void> {
    this.setupRendererAndLights();
    const arena = buildKstuArena();
    this.scene.add(arena.group);
    this.arenaSignal = arena.signalColumn;

    await this.physics.init();

    this.match.onTone = (freq, dur) => this.fx.playTone(freq, dur);

    this.mp = new MultiplayerClient({
      onStatus: (text) => this.ui.setPvpStatus(text),
      onRoomCreated: (code) => {
        this.ui.setPvpStatus(`Комната создана! Код для друга: ${code}. Нажмите «ВЫЕХАТЬ НА АРЕНУ», когда второй пилот войдёт.`);
      },
      onRoomJoined: (code, hostRobotId) => {
        this.opponentSpec = structuredClone(getRobotSpecById(hostRobotId));
        this.ui.setPvpStatus(`Вы вошли в комнату ${code} (Синий угол). Ожидаем старт от хоста...`);
      },
      onPeerJoined: (guestRobotId) => {
        this.opponentSpec = structuredClone(getRobotSpecById(guestRobotId));
        this.ui.setPvpStatus(`Второй пилот подключился (${this.opponentSpec.name})! Можно начинать матч.`);
      },
      onPeerRobot: (robotId) => {
        this.opponentSpec = structuredClone(getRobotSpecById(robotId));
      },
      onStartMatch: (hostRobotId, guestRobotId) => {
        this.mode = 'pvp';
        this.opponentSpec = structuredClone(getRobotSpecById(hostRobotId));
        this.playerSpec = structuredClone(getRobotSpecById(guestRobotId));
        void this.startMatchInternal();
      },
      onRemoteInput: (inp) => {
        this.remoteGuestInput = inp;
      },
      onRemoteState: (pkt) => {
        this.latestRemoteState = pkt;
        if (pkt.sparks) {
          for (const s of pkt.sparks) {
            this.fx.spawnSparks(new THREE.Vector3(s.x, s.y, s.z), s.count);
          }
        }
      },
      onRematch: () => {
        void this.startMatchInternal();
      },
      onPeerLeft: () => {
        this.ui.setPvpStatus('Второй пилот отключился.');
      },
      onError: (msg) => {
        this.ui.setPvpStatus(`Ошибка: ${msg}`);
      },
    });

    this.ui = new UIManager(this.input, {
      onStartMatch: () => void this.handleStartButton(),
      onReturnToMenu: () => this.returnToMenu(),
      onRematch: () => {
        if (this.mode === 'pvp' && this.mp.getRole() === 'host') {
          this.mp.sendRematch();
        }
        void this.startMatchInternal();
      },
      onTapOut: () => this.match.tapOut(this.isGuestRole() ? 'blue' : 'red'),
      onCameraChange: (cam) => this.cameraRig.setMode(cam),
      onToggleInvert: () => this.input.toggleInvert(),
      onToggleFailsafe: () => this.input.toggleFailsafe(),
      onResetTraining: () => this.physics.resetProps(),
      onToggleMute: () => {
        const next = !this.fx.isMuted();
        this.fx.setMuted(next);
        return next;
      },
      onSelectMode: (mode) => {
        this.mode = mode;
      },
      onSelectPlayerRobot: (robotId) => {
        this.customModelFile = null;
        this.playerSpec = structuredClone(getRobotSpecById(robotId));
        this.ui.updateComplianceNote(this.playerSpec);
        if (this.mp.isConnected()) this.mp.sendSelectRobot(robotId);
      },
      onSelectOpponentRobot: (robotId) => {
        this.opponentSpec = structuredClone(getRobotSpecById(robotId));
      },
      onCustomModelSelected: async (file) => {
        this.customModelFile = file;
        await loadCustomRobotFile(file, this.playerSpec);
      },
      onCustomJsonSelected: async (file) => {
        const text = await file.text();
        const parsed = JSON.parse(text) as Partial<RobotSpec>;
        this.playerSpec = { ...this.playerSpec, ...parsed };
        this.ui.updateComplianceNote(this.playerSpec);
      },
      onCreateRoom: (url) => {
        void this.mp.createRoom(url, this.playerSpec.id).catch(() => {});
      },
      onJoinRoom: (url, code) => {
        void this.mp.joinRoom(url, code, this.playerSpec.id).catch(() => {});
      },
    });

    this.input.onCameraHotkey = (slot) => {
      const map: CameraMode[] = ['booth1', 'booth2', 'overhead', 'corner', 'chase', 'free'];
      const mode = map[slot - 1];
      if (mode) {
        this.cameraRig.setMode(mode);
        this.ui.setActiveCameraButton(mode);
      }
    };
    this.input.onResetTrainingHotkey = () => {
      if (this.mode === 'training') this.physics.resetProps();
    };
    this.input.onTapOutHotkey = () => {
      if (this.mode !== 'training') {
        this.match.tapOut(this.isGuestRole() ? 'blue' : 'red');
      }
    };

    // Spawn showcase robots in arena for background preview behind menu
    await this.spawnSceneRobots(false);
    this.animate();
  }

  constructor() {
    const viewport = document.getElementById('viewport')!;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    viewport.appendChild(this.renderer.domElement);

    this.cameraRig = new CameraRig(this.renderer.domElement);
    this.fx = new EffectsManager(this.scene);

    const onViewportResize = () => {
      this.cameraRig.resize(window.innerWidth, window.innerHeight);
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', onViewportResize);
    document.addEventListener('fullscreenchange', onViewportResize);
  }

  private setupRendererAndLights(): void {
    this.scene.background = new THREE.Color(0x0b0f16);
    this.scene.fog = new THREE.Fog(0x0b0f16, 16, 36);

    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.85);
    this.scene.add(hemi);

    const overheadKey = new THREE.DirectionalLight(0xffffff, 1.8);
    overheadKey.position.set(2.5, 9.5, 2.5);
    overheadKey.castShadow = true;
    overheadKey.shadow.mapSize.set(2048, 2048);
    overheadKey.shadow.camera.near = 1;
    overheadKey.shadow.camera.far = 20;
    overheadKey.shadow.camera.left = -5;
    overheadKey.shadow.camera.right = 5;
    overheadKey.shadow.camera.top = 5;
    overheadKey.shadow.camera.bottom = -5;
    this.scene.add(overheadKey);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.65);
    rimLight.position.set(-4, 6, -5);
    this.scene.add(rimLight);
  }

  private isGuestRole(): boolean {
    return this.mode === 'pvp' && this.mp.getRole() === 'guest';
  }

  private async handleStartButton(): Promise<void> {
    this.fx.unlockAudio();
    if (this.mode === 'pvp') {
      if (this.mp.getRole() === 'host') {
        this.mp.sendStartMatch(this.playerSpec.id, this.opponentSpec.id);
      } else if (this.mp.getRole() === 'guest') {
        this.ui.setPvpStatus('Вы подключены как гость — дождитесь старта от хоста.');
        return;
      } else {
        this.ui.setPvpStatus('Сначала создайте комнату или войдите по коду!');
        return;
      }
    }
    await this.startMatchInternal();
  }

  private async startMatchInternal(): Promise<void> {
    this.input.clearDisconnectFailsafe();
    this.latestRemoteState = null;

    await this.spawnSceneRobots(this.mode === 'training');
    this.match.start(this.mode);
    this.ui.showMatchHud();

    // Default to operator booth matching the pilot's corner
    const cam: CameraMode = this.isGuestRole() ? 'booth2' : 'booth1';
    this.cameraRig.setMode(cam);
    this.ui.setActiveCameraButton(cam);
  }

  private returnToMenu(): void {
    this.match.stopToMenu();
    this.fx.updateSpinnerHum(0);
    this.arenaSignal.setState('red');
    this.ui.showMenu();
  }

  private clearVisuals(): void {
    if (this.visuals.red) this.scene.remove(this.visuals.red.wrapper);
    if (this.visuals.blue) this.scene.remove(this.visuals.blue.wrapper);
    this.visuals = {};
    this.physics.clearRobots();
    this.physics.clearProps(this.scene);
  }

  private async spawnSceneRobots(withTrainingProps: boolean): Promise<void> {
    this.clearVisuals();

    const redSpec = this.isGuestRole() ? this.opponentSpec : this.playerSpec;
    const blueSpec = this.isGuestRole() ? this.playerSpec : this.opponentSpec;

    const loadModel = async (spec: RobotSpec, useCustom: boolean): Promise<LoadedRobotModel> => {
      if (useCustom && this.customModelFile) {
        return loadCustomRobotFile(this.customModelFile, spec);
      }
      return loadRobotModelFromUrl(spec.modelUrl, spec);
    };

    const redModel = await loadModel(redSpec, !this.isGuestRole());
    const redWrapper = new THREE.Group();
    redWrapper.add(redModel.root);
    this.scene.add(redWrapper);
    this.visuals.red = { wrapper: redWrapper, model: redModel, spec: redSpec };
    this.physics.spawnRobot('red', redSpec, new THREE.Vector3(-2.85, 0.14, -2.85), Math.PI * 0.25);

    if (this.mode !== 'training') {
      const blueModel = await loadModel(blueSpec, this.isGuestRole());
      const blueWrapper = new THREE.Group();
      blueWrapper.add(blueModel.root);
      this.scene.add(blueWrapper);
      this.visuals.blue = { wrapper: blueWrapper, model: blueModel, spec: blueSpec };
      this.physics.spawnRobot('blue', blueSpec, new THREE.Vector3(2.85, 0.14, 2.85), -Math.PI * 0.75);
    }

    if (withTrainingProps) {
      try {
        const coneTemplate = await loadPropGlb('/models/training_cone.glb');
        const coneCoords: Array<[number, number]> = [
          [-1.2, -1.0],
          [0.0, 0.0],
          [1.2, 1.0],
          [-1.5, 1.5],
          [1.5, -1.5],
        ];
        for (const [cx, cz] of coneCoords) {
          const clone = coneTemplate.clone();
          this.scene.add(clone);
          this.physics.spawnProp('cone', clone, new THREE.Vector3(cx, 0.18, cz));
        }

        const dummyMesh = await loadPropGlb('/models/target_dummy.glb');
        this.scene.add(dummyMesh);
        this.physics.spawnProp('dummy', dummyMesh, new THREE.Vector3(1.8, 0.2, 1.8));
      } catch {
        // fallback if prop loading fails
      }
    }
  }

  private applySnapshotToVisual(vis: VisualRobot | undefined, snap: TransformSnapshot, weaponActive: boolean, failsafe: boolean): void {
    if (!vis) return;
    vis.wrapper.position.set(snap.p[0], snap.p[1] - vis.spec.dimensions.height * 0.48, snap.p[2]);
    vis.wrapper.quaternion.set(snap.q[0], snap.q[1], snap.q[2], snap.q[3]);

    for (const w of vis.model.wheels) {
      w.rotation.x = snap.wheelAngle;
    }

    if (vis.model.weaponNode) {
      if (vis.spec.weaponType === 'vert_spinner') {
        vis.model.weaponNode.rotation.x = snap.wAngle;
      } else if (vis.spec.weaponType === 'horiz_spinner') {
        vis.model.weaponNode.rotation.y = snap.wAngle;
      } else {
        vis.model.weaponNode.rotation.x = -snap.wLift;
      }
    }

    for (const bm of vis.model.beaconMaterials) {
      if (failsafe) {
        bm.emissive.setHex(0xef4444);
      } else if (weaponActive) {
        bm.emissive.setHex(0xf59e0b);
      } else {
        bm.emissive.setHex(0x22c55e);
      }
    }
  }

  private animate = (): void => {
    requestAnimationFrame(this.animate);
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    if (this.match.getPhase() === 'menu') {
      // Gentle showcase orbit around arena while in menu
      const t = now * 0.00025;
      this.cameraRig.camera.position.set(Math.cos(t) * 6.5, 4.1, Math.sin(t) * 6.5);
      this.cameraRig.camera.lookAt(0, 0.3, 0);
      this.renderer.render(this.scene, this.cameraRig.camera);
      return;
    }

    const isGuest = this.isGuestRole();
    const localPhysId: 'red' | 'blue' = isGuest ? 'blue' : 'red';
    const localPhys = this.physics.getRobot(localPhysId);
    const localInput = this.input.poll(localPhys?.inverted ?? false);

    let hudState: MatchHudState;

    if (isGuest) {
      // Guest sends inputs & applies authoritative snapshots from Host
      this.netSendTimer += dt;
      if (this.netSendTimer >= 1 / 60) {
        this.netSendTimer = 0;
        this.mp.sendGuestInput(localInput);
      }

      if (this.latestRemoteState) {
        hudState = this.latestRemoteState.hud;
        this.applySnapshotToVisual(this.visuals.red, this.latestRemoteState.red, hudState.red.weaponActive, hudState.red.failsafe);
        this.applySnapshotToVisual(this.visuals.blue, this.latestRemoteState.blue, hudState.blue.weaponActive, hudState.blue.failsafe);
        this.arenaSignal.setState(hudState.signalLight);
        this.ui.updateHud(hudState, localInput.invertDrive, localInput.failsafe);

        const maxRatio = Math.max(
          hudState.red.weaponMaxRpm > 0 ? hudState.red.weaponRpm / hudState.red.weaponMaxRpm : 0,
          hudState.blue.weaponMaxRpm > 0 ? hudState.blue.weaponRpm / hudState.blue.weaponMaxRpm : 0,
        );
        this.fx.updateSpinnerHum(maxRatio);

        const p = this.latestRemoteState.blue.p;
        const q = new THREE.Quaternion(...this.latestRemoteState.blue.q);
        const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
        this.cameraRig.update(new THREE.Vector3(...p), fwd, dt);
      }
    } else {
      // Authoritative local / AI / PvP-host simulation
      let blueInput: ControlInput | undefined;
      if (this.mode === 'ai') {
        const redR = this.physics.getRobot('red');
        const blueR = this.physics.getRobot('blue');
        if (redR && blueR && this.match.isDriveAllowed()) {
          blueInput = this.botAI.computeInput(blueR, redR, 0, dt);
        }
      } else if (this.mode === 'pvp') {
        blueInput = this.remoteGuestInput;
      }

      const impacts = this.physics.step(
        dt,
        { red: localInput, blue: blueInput },
        this.match.isWeaponAllowed(),
        this.match.isDriveAllowed(),
      );

      for (const imp of impacts) {
        this.fx.spawnSparks(imp.position, Math.min(48, Math.max(12, Math.round(imp.energyJ / 180))));
        this.fx.playImpactSound(imp.energyJ);
      }

      hudState = this.match.update(dt, this.physics);
      this.arenaSignal.setState(hudState.signalLight);

      const redSnap = this.physics.getSnapshot('red');
      const blueSnap = this.physics.getSnapshot('blue');
      if (redSnap) this.applySnapshotToVisual(this.visuals.red, redSnap, hudState.red.weaponActive, hudState.red.failsafe);
      if (blueSnap) this.applySnapshotToVisual(this.visuals.blue, blueSnap, hudState.blue.weaponActive, hudState.blue.failsafe);

      const maxRatio = Math.max(
        hudState.red.weaponMaxRpm > 0 ? hudState.red.weaponRpm / hudState.red.weaponMaxRpm : 0,
        hudState.blue.weaponMaxRpm > 0 ? hudState.blue.weaponRpm / hudState.blue.weaponMaxRpm : 0,
      );
      this.fx.updateSpinnerHum(maxRatio);

      this.ui.updateHud(hudState, localInput.invertDrive, localInput.failsafe);

      if (this.mode === 'pvp' && this.mp.getRole() === 'host' && redSnap && blueSnap) {
        this.netSendTimer += dt;
        if (this.netSendTimer >= 1 / 30) {
          this.netSendTimer = 0;
          this.mp.sendHostState({
            type: 'state',
            seq: ++this.netSeq,
            red: redSnap,
            blue: blueSnap,
            hud: hudState,
            sparks: impacts.map((i) => ({ x: i.position.x, y: i.position.y, z: i.position.z, count: 20 })),
          });
        }
      }

      if (redSnap) {
        const q = new THREE.Quaternion(...redSnap.q);
        const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
        this.cameraRig.update(new THREE.Vector3(...redSnap.p), fwd, dt);
      }
    }

    this.fx.update(dt);
    this.renderer.render(this.scene, this.cameraRig.camera);
  };
}

const app = new SimulatorApp();
void app.boot();
