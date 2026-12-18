import * as THREE from 'three';
import './style.css';
import { BotAI } from './ai/BotAI';
import { ArenaBuildResult, buildKstuArena, getArenaConfig } from './arena/KstuArena';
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
  ALL_SLOTS,
  ArenaId,
  CameraMode,
  ControlInput,
  GameMode,
  getSlotTeam,
  isTeamFormat,
  MatchFormat,
  MatchHudState,
  NetStatePacket,
  RobotSpec,
  RosterEntry,
  SLOT_LABELS,
  SlotId,
  TransformSnapshot,
} from './types';
import { AiPreset, UIManager } from './ui/UIManager';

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
  private aiControllers: Partial<Record<SlotId, BotAI>> = {};
  private ui!: UIManager;
  private mp!: MultiplayerClient;

  private arenaId: ArenaId = 'expanded_obstacles';
  private arenaBuild!: ArenaBuildResult;
  private mode: GameMode = 'training';
  private aiPreset: AiPreset = '2';
  private currentMatchFormat: MatchFormat = 'ffa';
  private playerSpec: RobotSpec = structuredClone(ROBOT_CATALOG[0]);
  private opponentSpec: RobotSpec = structuredClone(ROBOT_CATALOG[1]);
  private customModelFile: File | null = null;

  private activeRoster: RosterEntry[] = [{ slot: 'red', robotId: ROBOT_CATALOG[0].id }];
  private dynamicGroup = new THREE.Group();
  private spawnGen = 0;
  private visuals: Partial<Record<SlotId, VisualRobot>> = {};
  private remoteInputs: Partial<Record<SlotId, ControlInput>> = {};
  private latestRemoteState: NetStatePacket | null = null;
  private netSendTimer = 0;
  private netSeq = 0;
  private lastTime = performance.now();

  async boot(): Promise<void> {
    this.setupRendererAndLights();
    await this.physics.init(getArenaConfig(this.arenaId));
    this.applyArena(this.arenaId);

    this.match.onTone = (freq, dur) => this.fx.playTone(freq, dur);

    this.mp = new MultiplayerClient({
      onStatus: (text) => this.ui.setPvpStatus(text),
      onRoomCreated: (code, _slot, players, matchFormat) => {
        this.renderRoomRoster(code, players, true, matchFormat);
      },
      onRoomJoined: (code, _slot, players, matchFormat) => {
        this.renderRoomRoster(code, players, false, matchFormat);
      },
      onRoomPlayers: (players, matchFormat) => {
        const code = this.mp.getRoomCode() ?? '----';
        this.renderRoomRoster(code, players, this.mp.isHost(), matchFormat);
      },
      onStartMatch: (roster, arenaId, matchFormat) => {
        this.mode = 'pvp';
        if (arenaId !== this.arenaId) {
          this.applyArena(arenaId);
        }
        void this.startMatchWithRoster(roster, matchFormat);
      },
      onRemoteInput: (slot, inp) => {
        this.remoteInputs[slot] = inp;
      },
      onRemoteTapOut: (slot) => {
        if (this.mp.isHost()) {
          this.match.tapOut(slot, this.physics);
        }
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
        void this.startMatchWithRoster(this.activeRoster, this.currentMatchFormat);
      },
      onPeerLeft: (slot) => {
        if (slot === 'red') {
          this.ui.setPvpStatus('Хост закрыл комнату.');
          this.ui.updatePvpLobbyControls({
            inRoom: false,
            isHost: false,
            localReady: false,
            canStart: false,
            matchFormat: 'ffa',
          });
        } else {
          delete this.remoteInputs[slot];
        }
      },
      onError: (msg) => {
        this.ui.setPvpStatus(`Ошибка: ${msg}`);
      },
    });

    this.ui = new UIManager(this.input, {
      onStartMatch: () => void this.handleStartButton(),
      onReturnToMenu: () => this.returnToMenu(),
      onRematch: () => {
        if (this.mode === 'pvp' && this.mp.isHost()) {
          this.mp.sendRematch();
        }
        void this.startMatchWithRoster(this.activeRoster, this.currentMatchFormat);
      },
      onTapOut: () => {
        if (this.isGuestRole()) {
          this.mp.sendTapOut();
        } else {
          this.match.tapOut(this.getLocalSlot(), this.physics);
        }
      },
      onCameraChange: (cam) => this.cameraRig.setMode(cam),
      onToggleInvert: () => this.input.toggleInvert(),
      onToggleFailsafe: () => this.input.toggleFailsafe(),
      onResetTraining: () => this.physics.resetProps(),
      onToggleMute: () => {
        const next = !this.fx.isMuted();
        this.fx.setMuted(next);
        return next;
      },
      onSelectArena: (nextArena) => {
        this.applyArena(nextArena);
        void this.spawnSceneRobots([{ slot: 'red', robotId: this.playerSpec.id }], false);
      },
      onSelectMode: (mode) => {
        this.mode = mode;
        if (mode === 'pvp' && this.mp.isConnected()) {
          const code = this.mp.getRoomCode() ?? '----';
          this.renderRoomRoster(code, this.mp.getPlayers(), this.mp.isHost(), this.mp.getMatchFormat());
        }
      },
      onSelectAiPreset: (preset) => {
        this.aiPreset = preset;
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
      onTogglePvpReady: () => {
        if (!this.mp.isConnected() || this.mp.isHost()) return;
        this.mp.sendSetReady(!this.mp.isLocalReady());
      },
      onSelectPvpFormat: (format) => {
        if (this.mp.isConnected() && this.mp.isHost()) {
          this.mp.sendSetFormat(format);
        }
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
        if (this.isGuestRole()) {
          this.mp.sendTapOut();
        } else {
          this.match.tapOut(this.getLocalSlot(), this.physics);
        }
      }
    };

    // Showcase preview behind menu
    await this.spawnSceneRobots([{ slot: 'red', robotId: this.playerSpec.id }], false);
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
    this.scene.add(this.dynamicGroup);

    const onViewportResize = () => {
      const w = window.visualViewport?.width ?? window.innerWidth;
      const h = window.visualViewport?.height ?? window.innerHeight;
      this.cameraRig.resize(w, h);
      this.renderer.setSize(w, h);
    };
    window.addEventListener('resize', onViewportResize);
    window.visualViewport?.addEventListener('resize', onViewportResize);
    document.addEventListener('fullscreenchange', onViewportResize);
    document.addEventListener('webkitfullscreenchange', onViewportResize);
  }

  private applyArena(nextArena: ArenaId): void {
    this.arenaId = nextArena;
    if (this.arenaBuild) {
      this.scene.remove(this.arenaBuild.group);
    }
    this.arenaBuild = buildKstuArena(nextArena);
    this.scene.add(this.arenaBuild.group);
    this.physics.rebuildArena(this.arenaBuild.config);
    this.cameraRig.setArenaConfig(this.arenaBuild.config);
  }

  private getCornerSpawn(slot: SlotId): { pos: [number, number, number]; yaw: number } {
    const c = this.arenaBuild.config.cornerOffset;
    switch (slot) {
      case 'red':
        return { pos: [-c, 0.14, -c], yaw: Math.PI * 0.25 };
      case 'blue':
        return { pos: [c, 0.14, c], yaw: -Math.PI * 0.75 };
      case 'green':
        return { pos: [-c, 0.14, c], yaw: Math.PI * 0.75 };
      case 'yellow':
        return { pos: [c, 0.14, -c], yaw: -Math.PI * 0.25 };
      case 'purple':
        return { pos: [-c, 0.14, 0], yaw: Math.PI * 0.5 };
      case 'cyan':
        return { pos: [c, 0.14, 0], yaw: -Math.PI * 0.5 };
    }
  }

  private getPvpStartReadiness(
    players: RosterEntry[],
    matchFormat: MatchFormat,
  ): { canStart: boolean; reason?: string } {
    if (players.length < 2) {
      return { canStart: false, reason: 'ЖДЁМ ИГРОКА' };
    }
    const guests = players.filter((p) => p.slot !== 'red');
    const unready = guests.filter((g) => !g.ready);
    if (unready.length > 0) {
      return { canStart: false, reason: `ЖДЁМ ГОТОВ (${guests.length - unready.length}/${guests.length})` };
    }
    if (isTeamFormat(matchFormat)) {
      const hasA = players.some((p) => getSlotTeam(p.slot) === 'A');
      const hasB = players.some((p) => getSlotTeam(p.slot) === 'B');
      if (!hasA || !hasB) {
        return { canStart: false, reason: 'НУЖНЫ 2 КОМАНДЫ' };
      }
    }
    return { canStart: true };
  }

  private renderRoomRoster(
    code: string,
    players: RosterEntry[],
    isHost: boolean,
    matchFormat: MatchFormat = 'ffa',
  ): void {
    const mySlot = this.mp.getSlot();
    const list = players
      .map((p) => {
        const name = getRobotSpecById(p.robotId).name;
        const you = p.slot === mySlot ? ' (Вы)' : '';
        const badge = p.slot === 'red' ? '👑' : p.ready ? '✅' : '⏳';
        return `${badge} ${SLOT_LABELS[p.slot]}${you}: ${name}`;
      })
      .join(' · ');

    const readiness = this.getPvpStartReadiness(players, matchFormat);
    const fmtLabel = matchFormat === 'team_2v2' ? '2 на 2' : matchFormat === 'team_3v3' ? '3 на 3' : 'FFA';
    const tail = isHost
      ? readiness.canStart
        ? 'Все готовы — можно начинать!'
        : players.length < 2
          ? 'Ждём соперников (до 6 игроков).'
          : 'Ждём, пока все нажмут «Готово».'
      : this.mp.isLocalReady()
        ? 'Вы готовы! Ожидаем старт от хоста.'
        : 'Нажмите «Готово», чтобы хост смог начать.';

    this.ui.setPvpStatus(`Комната ${code} (${players.length}/6 · ${fmtLabel}): ${list}. ${tail}`);
    this.ui.updatePvpLobbyControls({
      inRoom: true,
      isHost,
      localReady: this.mp.isLocalReady(),
      canStart: readiness.canStart,
      startBlockReason: readiness.reason,
      matchFormat,
    });
  }

  private setupRendererAndLights(): void {
    this.scene.background = new THREE.Color(0x0b0f16);
    this.scene.fog = new THREE.Fog(0x0b0f16, 28, 68);

    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.85);
    this.scene.add(hemi);

    const overheadKey = new THREE.DirectionalLight(0xffffff, 1.8);
    overheadKey.position.set(4.5, 13.5, 4.5);
    overheadKey.castShadow = true;
    overheadKey.shadow.mapSize.set(2048, 2048);
    overheadKey.shadow.camera.near = 1;
    overheadKey.shadow.camera.far = 34;
    overheadKey.shadow.camera.left = -10.5;
    overheadKey.shadow.camera.right = 10.5;
    overheadKey.shadow.camera.top = 10.5;
    overheadKey.shadow.camera.bottom = -10.5;
    this.scene.add(overheadKey);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.65);
    rimLight.position.set(-5, 7, -6);
    this.scene.add(rimLight);
  }

  private getLocalSlot(): SlotId {
    if (this.mode === 'pvp') {
      return this.mp.getSlot() ?? 'red';
    }
    return 'red';
  }

  private isGuestRole(): boolean {
    return this.mode === 'pvp' && !this.mp.isHost();
  }

  private buildAiSetup(): { roster: RosterEntry[]; matchFormat: MatchFormat } {
    const count =
      this.aiPreset === '2v2'
        ? 4
        : this.aiPreset === '3v3' || this.aiPreset === '6'
          ? 6
          : this.aiPreset === '4'
            ? 4
            : this.aiPreset === '3'
              ? 3
              : 2;
    const matchFormat: MatchFormat =
      this.aiPreset === '2v2' ? 'team_2v2' : this.aiPreset === '3v3' ? 'team_3v3' : 'ffa';

    const roster: RosterEntry[] = [{ slot: 'red', robotId: this.playerSpec.id }];
    const pool = [
      this.opponentSpec.id,
      ...ROBOT_CATALOG.map((r) => r.id).filter((id) => id !== this.opponentSpec.id),
    ];
    for (let i = 1; i < count; i++) {
      roster.push({
        slot: ALL_SLOTS[i],
        robotId: pool[(i - 1) % pool.length],
      });
    }
    return { roster, matchFormat };
  }

  private async handleStartButton(): Promise<void> {
    this.fx.unlockAudio();
    if (this.mode === 'training') {
      await this.startMatchWithRoster([{ slot: 'red', robotId: this.playerSpec.id }], 'ffa');
      return;
    }

    if (this.mode === 'ai') {
      const setup = this.buildAiSetup();
      await this.startMatchWithRoster(setup.roster, setup.matchFormat);
      return;
    }

    if (this.mp.isHost()) {
      const players = this.mp.getPlayers();
      const fmt = this.mp.getMatchFormat();
      const readiness = this.getPvpStartReadiness(players, fmt);
      if (!readiness.canStart) {
        this.ui.setPvpStatus(
          players.length < 2
            ? 'Нужно минимум 2 игрока (или запустите «Бой с ИИ»).'
            : 'Нельзя начать: не все участники нажали «Готово»!',
        );
        return;
      }
      this.mp.sendStartMatch(players, this.arenaId, fmt);
      await this.startMatchWithRoster(players, fmt);
    } else if (this.mp.isConnected()) {
      this.ui.setPvpStatus('Вы подключены как гость — нажмите «Готово» и дождитесь старта хоста.');
    } else {
      this.ui.setPvpStatus('Сначала создайте комнату или войдите по коду!');
    }
  }

  private async startMatchWithRoster(roster: RosterEntry[], matchFormat: MatchFormat = 'ffa'): Promise<void> {
    this.input.clearDisconnectFailsafe();
    this.latestRemoteState = null;
    this.remoteInputs = {};
    this.activeRoster = roster;
    this.currentMatchFormat = matchFormat;

    this.physics.setTeamMode(isTeamFormat(matchFormat));

    this.aiControllers = {};
    if (this.mode === 'ai') {
      for (const entry of roster) {
        if (entry.slot !== 'red') {
          this.aiControllers[entry.slot] = new BotAI();
        }
      }
    }

    await this.spawnSceneRobots(roster, this.mode === 'training');
    if (!this.visuals[this.getLocalSlot()] && roster.length > 0) {
      // A newer match start superseded this spawn before it finished
      return;
    }
    this.match.start(
      this.mode,
      roster.map((r) => r.slot),
      matchFormat,
    );
    this.ui.showMatchHud();

    const localSlot = this.getLocalSlot();
    const cam: CameraMode = getSlotTeam(localSlot) === 'B' ? 'booth2' : 'booth1';
    this.cameraRig.setMode(cam);
    this.ui.setActiveCameraButton(cam);
  }

  private returnToMenu(): void {
    this.match.stopToMenu();
    this.fx.updateSpinnerHum(0);
    this.arenaBuild.signalColumn.setState('red');
    this.ui.showMenu();
    if (this.mode === 'pvp' && this.mp.isConnected()) {
      const code = this.mp.getRoomCode() ?? '----';
      this.renderRoomRoster(code, this.mp.getPlayers(), this.mp.isHost(), this.mp.getMatchFormat());
    }
  }

  private clearVisuals(): void {
    this.spawnGen += 1;
    this.dynamicGroup.clear();
    this.visuals = {};
    this.physics.clearRobots();
    this.physics.clearProps();
  }

  private async spawnSceneRobots(roster: RosterEntry[], withTrainingProps: boolean): Promise<void> {
    this.clearVisuals();
    const myGen = this.spawnGen;
    const localSlot = this.getLocalSlot();

    for (const entry of roster) {
      if (myGen !== this.spawnGen) return;
      const isLocal = entry.slot === localSlot;
      const spec = isLocal
        ? this.playerSpec
        : structuredClone(getRobotSpecById(entry.robotId));

      const model: LoadedRobotModel =
        isLocal && this.customModelFile
          ? await loadCustomRobotFile(this.customModelFile, spec)
          : await loadRobotModelFromUrl(spec.modelUrl, spec);

      if (myGen !== this.spawnGen) return;

      const wrapper = new THREE.Group();
      wrapper.add(model.root);
      const spawn = this.getCornerSpawn(entry.slot);
      const spawnY = Math.max(0.14, -model.lowestColliderY + 0.03);
      wrapper.position.set(spawn.pos[0], spawnY, spawn.pos[2]);
      wrapper.rotation.y = spawn.yaw;
      this.dynamicGroup.add(wrapper);
      this.visuals[entry.slot] = { wrapper, model, spec };

      this.physics.spawnRobot(
        entry.slot,
        spec,
        new THREE.Vector3(spawn.pos[0], spawnY, spawn.pos[2]),
        spawn.yaw,
        {
          chassis: model.chassisCollider,
          wheels: model.wheelColliders,
          lowestY: model.lowestColliderY,
        },
      );
    }

    if (myGen !== this.spawnGen) return;

    if (withTrainingProps) {
      try {
        const coneTemplate = await loadPropGlb('/models/training_cone.glb');
        if (myGen !== this.spawnGen) return;
        const coneCoords: Array<[number, number]> =
          this.arenaBuild.config.halfSize >= 8
            ? [
                [-5.5, -1.8],
                [-2.2, -5.2],
                [2.2, 5.2],
                [5.5, 1.8],
                [-5.5, 1.8],
              ]
            : this.arenaBuild.config.hasObstacles
              ? [
                  [-3.6, -1.2],
                  [-1.4, -3.5],
                  [1.4, 3.5],
                  [3.6, 1.2],
                  [-3.6, 1.2],
                ]
              : [
                  [-1.2, -1.0],
                  [0.0, 0.0],
                  [1.2, 1.0],
                  [-1.5, 1.5],
                  [1.5, -1.5],
                ];
        for (const [cx, cz] of coneCoords) {
          const clone = coneTemplate.clone();
          this.dynamicGroup.add(clone);
          this.physics.spawnProp('cone', clone, new THREE.Vector3(cx, 0.18, cz));
        }

        const dummyMesh = await loadPropGlb('/models/target_dummy.glb');
        if (myGen !== this.spawnGen) return;
        this.dynamicGroup.add(dummyMesh);
        const dummyCoord =
          this.arenaBuild.config.halfSize >= 8
            ? [5.6, 5.6]
            : this.arenaBuild.config.hasObstacles
              ? [3.5, 3.5]
              : [1.8, 1.8];
        this.physics.spawnProp('dummy', dummyMesh, new THREE.Vector3(dummyCoord[0], 0.2, dummyCoord[1]));
      } catch {
        // fallback if prop loading fails
      }
    }
  }

  private applySnapshotToVisual(
    vis: VisualRobot | undefined,
    snap: TransformSnapshot,
    weaponActive: boolean,
    failsafe: boolean,
  ): void {
    if (!vis) return;
    vis.wrapper.position.set(snap.p[0], snap.p[1], snap.p[2]);
    vis.wrapper.quaternion.set(snap.q[0], snap.q[1], snap.q[2], snap.q[3]);

    if (vis.model.leftWheels.length > 0 || vis.model.rightWheels.length > 0) {
      for (const w of vis.model.leftWheels) {
        w.rotation.x = -snap.wheelAngle;
      }
      const rightAngle = snap.wheelAngleR ?? snap.wheelAngle;
      for (const w of vis.model.rightWheels) {
        w.rotation.x = -rightAngle;
      }
    } else {
      for (const w of vis.model.wheels) {
        w.rotation.x = -snap.wheelAngle;
      }
    }

    if (vis.model.sawDiscNode) {
      vis.model.sawDiscNode.rotation.x =
        vis.spec.id === 'sawblaze' || vis.spec.id === 'skorpion_hs' ? -snap.wAngle : snap.wAngle;
    }

    if (vis.model.weaponNode) {
      if (vis.spec.weaponType === 'vert_spinner') {
        vis.model.weaponNode.rotation.x = snap.wAngle;
      } else if (vis.spec.weaponType === 'horiz_spinner') {
        vis.model.weaponNode.rotation.y = snap.wAngle;
      } else if (vis.spec.weaponType === 'punch_drum') {
        vis.model.weaponNode.rotation.x = snap.wAngle;
        if (vis.model.weaponNode.userData.restZ === undefined) {
          vis.model.weaponNode.userData.restZ = vis.model.weaponNode.position.z;
        }
        vis.model.weaponNode.position.z =
          (vis.model.weaponNode.userData.restZ as number) - snap.wLift * 0.28;
      } else if (vis.spec.id === 'sawblaze') {
        vis.model.weaponNode.rotation.x = 0.55 - snap.wLift;
      } else if (vis.spec.id === 'skorpion_hs') {
        vis.model.weaponNode.rotation.x = 0.38 - snap.wLift;
      } else if (vis.spec.id === 'shatter') {
        vis.model.weaponNode.rotation.x = 1.15 - snap.wLift;
      } else if (vis.spec.id === 'quantum') {
        vis.model.weaponNode.rotation.x = 0.18 - snap.wLift;
      } else if (vis.spec.id === 'mamont_cr') {
        vis.model.weaponNode.rotation.x = 0.16 - snap.wLift;
      } else if (
        vis.spec.weaponType === 'hammer' ||
        vis.spec.weaponType === 'hammersaw' ||
        vis.spec.weaponType === 'crusher'
      ) {
        vis.model.weaponNode.rotation.x = -snap.wLift;
      } else if (
        vis.spec.weaponType === 'flipper' ||
        vis.spec.weaponType === 'wedge' ||
        vis.spec.weaponType === 'lifter' ||
        vis.spec.weaponType === 'lifter_spinner'
      ) {
        vis.model.weaponNode.rotation.x = snap.wLift;
      } else if (vis.spec.weaponType === 'dash_ram') {
        if (vis.model.weaponNode.userData.restZ === undefined) {
          vis.model.weaponNode.userData.restZ = vis.model.weaponNode.position.z;
        }
        vis.model.weaponNode.position.z =
          (vis.model.weaponNode.userData.restZ as number) - snap.wLift * 0.22;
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

    this.arenaBuild.update(dt);

    if (this.match.getPhase() === 'menu') {
      const t = now * 0.00025;
      const orbitDist = this.arenaBuild.config.halfSize + 3.2;
      this.cameraRig.camera.position.set(
        Math.cos(t) * orbitDist,
        this.arenaBuild.config.height + 1.2,
        Math.sin(t) * orbitDist,
      );
      this.cameraRig.camera.lookAt(0, 0.3, 0);
      this.renderer.render(this.scene, this.cameraRig.camera);
      return;
    }

    const isGuest = this.isGuestRole();
    const localSlot = this.getLocalSlot();
    const localPhys = this.physics.getRobot(localSlot);
    const guestInverted = this.latestRemoteState?.hud?.robots?.[localSlot]?.inverted ?? false;
    const localInput = this.input.poll(isGuest ? guestInverted : (localPhys?.inverted ?? false));

    let hudState: MatchHudState;

    if (isGuest) {
      this.netSendTimer += dt;
      if (this.netSendTimer >= 1 / 60) {
        this.netSendTimer = 0;
        this.mp.sendGuestInput(localInput);
      }

      if (this.latestRemoteState?.transforms && this.latestRemoteState?.hud?.robots) {
        hudState = this.latestRemoteState.hud;
        for (const slot of hudState.activeSlots ?? []) {
          const snap = this.latestRemoteState.transforms[slot];
          const tel = hudState.robots[slot];
          if (snap && tel) {
            this.applySnapshotToVisual(this.visuals[slot], snap, tel.weaponActive, tel.failsafe);
            const wType = this.visuals[slot]?.spec.weaponType;
            if (wType === 'flamethrower' && tel.weaponActive) {
              const q = new THREE.Quaternion(...snap.q);
              const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
              this.fx.spawnFlameBurst(new THREE.Vector3(...snap.p), fwd);
            } else if (wType === 'dash_ram' && snap.wLift > 0.35) {
              const q = new THREE.Quaternion(...snap.q);
              const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
              this.fx.spawnDashBurst(new THREE.Vector3(...snap.p), fwd);
            }
          }
        }
        this.arenaBuild.signalColumn.setState(hudState.signalLight);
        const guestSnap = this.latestRemoteState.transforms[localSlot];
        const guestVis = this.visuals[localSlot];
        let guestNeedsSelfRight = false;
        if (guestSnap && guestVis && !guestVis.spec.invertible) {
          const up = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(...guestSnap.q));
          guestNeedsSelfRight = up.y < 0.45;
        }
        this.ui.updateHud(hudState, localInput.invertDrive, localInput.failsafe, guestNeedsSelfRight);

        let maxRatio = 0;
        for (const slot of hudState.activeSlots ?? []) {
          const tel = hudState.robots[slot];
          if (tel && tel.weaponMaxRpm > 0) {
            maxRatio = Math.max(maxRatio, tel.weaponRpm / tel.weaponMaxRpm);
          }
        }
        this.fx.updateSpinnerHum(maxRatio);

        const localSnap = this.latestRemoteState.transforms[localSlot];
        if (localSnap) {
          const q = new THREE.Quaternion(...localSnap.q);
          const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
          this.cameraRig.update(new THREE.Vector3(...localSnap.p), fwd, dt);
        }
      } else {
        const spawn = this.getCornerSpawn(localSlot);
        const fwd = new THREE.Vector3(Math.sin(spawn.yaw), 0, Math.cos(spawn.yaw));
        this.cameraRig.update(new THREE.Vector3(spawn.pos[0], spawn.pos[1], spawn.pos[2]), fwd, dt);
      }
    } else {
      const inputs: Partial<Record<SlotId, ControlInput>> = { red: localInput };
      const allRobots = this.physics.getAllRobots();

      if (this.mode === 'ai' && this.match.isDriveAllowed()) {
        const teamMode = isTeamFormat(this.currentMatchFormat);
        for (const r of allRobots) {
          if (r.id === 'red') continue;
          const ai = this.aiControllers[r.id];
          if (ai) {
            inputs[r.id] = ai.computeInput(r, allRobots, 0, dt, this.arenaBuild.config.pillars, teamMode);
          }
        }
      } else if (this.mode === 'pvp') {
        for (const entry of this.activeRoster) {
          if (entry.slot !== 'red' && this.remoteInputs[entry.slot]) {
            inputs[entry.slot] = this.remoteInputs[entry.slot];
          }
        }
      }

      const impacts = this.physics.step(
        dt,
        inputs,
        this.match.isWeaponAllowed(),
        this.match.isDriveAllowed(),
      );

      for (const imp of impacts) {
        this.fx.spawnSparks(imp.position, Math.min(48, Math.max(12, Math.round(imp.energyJ / 180))));
        this.fx.playImpactSound(imp.energyJ);
      }

      hudState = this.match.update(dt, this.physics, this.arenaBuild.config.halfSize);
      this.arenaBuild.signalColumn.setState(hudState.signalLight);

      const transforms: Partial<Record<SlotId, TransformSnapshot>> = {};
      let maxRatio = 0;
      for (const slot of hudState.activeSlots) {
        const snap = this.physics.getSnapshot(slot);
        const tel = hudState.robots[slot];
        if (snap) {
          transforms[slot] = snap;
          if (tel) {
            this.applySnapshotToVisual(this.visuals[slot], snap, tel.weaponActive, tel.failsafe);
            const wType = this.visuals[slot]?.spec.weaponType;
            if (wType === 'flamethrower' && tel.weaponActive) {
              const q = new THREE.Quaternion(...snap.q);
              const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
              this.fx.spawnFlameBurst(new THREE.Vector3(...snap.p), fwd);
            } else if (wType === 'dash_ram' && snap.wLift > 0.35) {
              const q = new THREE.Quaternion(...snap.q);
              const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
              this.fx.spawnDashBurst(new THREE.Vector3(...snap.p), fwd);
            }
            if (tel.weaponMaxRpm > 0) {
              maxRatio = Math.max(maxRatio, tel.weaponRpm / tel.weaponMaxRpm);
            }
          }
        }
      }

      this.fx.updateSpinnerHum(maxRatio);
      let hostNeedsSelfRight = false;
      const hostVis = this.visuals[localSlot];
      const hostSnap = transforms[localSlot];
      if (hostSnap && hostVis && !hostVis.spec.invertible) {
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(...hostSnap.q));
        hostNeedsSelfRight = up.y < 0.45;
      }
      this.ui.updateHud(hudState, localInput.invertDrive, localInput.failsafe, hostNeedsSelfRight);

      if (this.mode === 'pvp' && this.mp.isHost()) {
        this.netSendTimer += dt;
        if (this.netSendTimer >= 1 / 30) {
          this.netSendTimer = 0;
          this.mp.sendHostState({
            type: 'state',
            seq: ++this.netSeq,
            transforms,
            hud: hudState,
            sparks: impacts.map((i) => ({ x: i.position.x, y: i.position.y, z: i.position.z, count: 20 })),
          });
        }
      }

      const redSnap = transforms.red;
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
