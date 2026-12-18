import { InputManager } from '../input/InputManager';
import {
  computeWeaponEnergyJ,
  HUD_MAX_ENERGY_J,
  ROBOT_CATALOG,
} from '../robot/RobotCatalog';
import {
  ArenaId,
  CameraMode,
  GameMode,
  getSlotTeam,
  isTeamFormat,
  MatchFormat,
  MatchHudState,
  MixerMode,
  RobotSpec,
  RobotTelemetry,
  SLOT_LABELS,
  SlotId,
} from '../types';
import { TouchControls } from './TouchControls';

export type AiPreset = '2' | '3' | '4' | '2v2' | '6' | '3v3';

export interface UIHandlers {
  onStartMatch: () => void;
  onReturnToMenu: () => void;
  onRematch: () => void;
  onTapOut: () => void;
  onCameraChange: (mode: CameraMode) => void;
  onToggleInvert: () => void;
  onToggleFailsafe: () => void;
  onResetTraining: () => void;
  onToggleMute: () => boolean;
  onSelectArena: (arenaId: ArenaId) => void;
  onSelectMode: (mode: GameMode) => void;
  onSelectAiPreset: (preset: AiPreset) => void;
  onSelectPlayerRobot: (robotId: string) => void;
  onSelectOpponentRobot: (robotId: string) => void;
  onCustomModelSelected: (file: File) => Promise<void>;
  onCustomJsonSelected: (file: File) => Promise<void>;
  onCreateRoom: (serverUrl: string) => void;
  onJoinRoom: (serverUrl: string, code: string) => void;
  onTogglePvpReady: () => void;
  onSelectPvpFormat: (format: MatchFormat) => void;
}

export class UIManager {
  private input: InputManager;
  private handlers: UIHandlers;
  private touchControls: TouchControls;

  private hudEl = document.getElementById('hud')!;
  private menuEl = document.getElementById('menu-overlay')!;
  private calEl = document.getElementById('cal-modal')!;
  private resultEl = document.getElementById('result-modal')!;
  private bannerEl = document.getElementById('hud-banner')!;
  private toastEl = document.getElementById('toast-msg')!;
  private toastTimer: number | null = null;

  private selectedMode: GameMode = 'training';
  private selectedRobotId = ROBOT_CATALOG[0].id;
  private robotFilter: 'all' | 'light' | 'medium' | 'heavy' = 'all';
  private currentCameraMode: CameraMode = 'booth1';
  private calPollHandle: number | null = null;
  private renderedSlotsKey = '';

  constructor(input: InputManager, handlers: UIHandlers) {
    this.input = input;
    this.handlers = handlers;
    this.touchControls = new TouchControls(input);

    this.renderRobotList(ROBOT_CATALOG[0]);
    this.initDefaultWsUrl();
    this.bindEvents();
    this.updateComplianceNote(ROBOT_CATALOG[0]);
  }

  private initDefaultWsUrl(): void {
    const inp = document.getElementById('pvp-server-url') as HTMLInputElement | null;
    if (!inp) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    if (window.location.port === '5173') {
      inp.value = `${proto}//${window.location.hostname}:8787/ws`;
    } else {
      inp.value = `${proto}//${window.location.host}/ws`;
    }
  }

  private bindEvents(): void {
    // Arena select
    const arenaSelect = document.getElementById('arena-select') as HTMLSelectElement;
    arenaSelect.addEventListener('change', () => {
      this.handlers.onSelectArena(arenaSelect.value as ArenaId);
    });

    // Mode tabs
    document.querySelectorAll<HTMLButtonElement>('#mode-tabs button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as GameMode;
        this.selectedMode = mode;
        document.querySelectorAll('#mode-tabs button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('ai-options')!.classList.toggle('hidden', mode !== 'ai');
        document.getElementById('pvp-options')!.classList.toggle('hidden', mode !== 'pvp');
        if (mode !== 'pvp') {
          this.setLaunchButtonState(true);
        }
        this.handlers.onSelectMode(mode);
      });
    });

    // AI preset selector (2, 3, 4, 2v2, 6, 3v3)
    const aiCountSelect = document.getElementById('ai-count-select') as HTMLSelectElement;
    aiCountSelect.addEventListener('change', () => {
      const val = aiCountSelect.value as AiPreset;
      this.handlers.onSelectAiPreset(val);
    });

    // Opponent select
    const oppSelect = document.getElementById('ai-opponent-select') as HTMLSelectElement;
    oppSelect.innerHTML = '';
    for (const r of ROBOT_CATALOG) {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = `${r.name} — ${r.subtitle}`;
      oppSelect.appendChild(opt);
    }
    oppSelect.value = ROBOT_CATALOG[1].id;
    oppSelect.addEventListener('change', () => {
      this.handlers.onSelectOpponentRobot(oppSelect.value);
    });

    // Launch match
    document.getElementById('btn-start-match')!.addEventListener('click', () => {
      this.handlers.onStartMatch();
    });

    // Camera bar
    document.querySelectorAll<HTMLButtonElement>('#cam-bar button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.cam as CameraMode;
        this.setActiveCameraButton(mode);
        this.handlers.onCameraChange(mode);
      });
    });

    // HUD buttons
    document.getElementById('btn-invert')!.addEventListener('click', () => this.handlers.onToggleInvert());
    document.getElementById('btn-failsafe')!.addEventListener('click', () => this.handlers.onToggleFailsafe());
    document.getElementById('btn-selfright')?.addEventListener('click', () => this.input.triggerSelfRight());
    document.getElementById('btn-reset-training')!.addEventListener('click', () => this.handlers.onResetTraining());
    document.getElementById('btn-tapout')!.addEventListener('click', () => this.handlers.onTapOut());
    document.getElementById('btn-menu-return')!.addEventListener('click', () => this.handlers.onReturnToMenu());
    document.getElementById('btn-mute')!.addEventListener('click', () => {
      const muted = this.handlers.onToggleMute();
      document.getElementById('btn-mute')!.textContent = muted ? 'Звук: ВЫКЛ' : 'Звук: ВКЛ';
    });

    const toggleFullscreen = async () => {
      const docEl = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      const fsEl = document.fullscreenElement || doc.webkitFullscreenElement;
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (mode: string) => Promise<void>;
        unlock?: () => void;
      };

      try {
        if (!fsEl) {
          if (docEl.requestFullscreen) {
            await docEl.requestFullscreen();
          } else if (docEl.webkitRequestFullscreen) {
            await docEl.webkitRequestFullscreen();
          } else {
            // iOS iPhone Safari fallback: maximize viewport + hide address bar hint
            const active = document.body.classList.toggle('mobile-immersive');
            window.scrollTo(0, 1);
            window.dispatchEvent(new Event('resize'));
            updateFullscreenButtons();
            if (active) {
              this.showToast('Включён расширенный экран. Для 100% полного экрана на iPhone: Поделиться → На экран «Домой».');
            }
            return;
          }
          if (this.touchControls.isTouchDevice()) {
            try {
              await orientation?.lock?.('landscape');
            } catch {
              // ignore if browser blocks orientation lock
            }
          }
        } else {
          if (document.exitFullscreen) {
            await document.exitFullscreen();
          } else if (doc.webkitExitFullscreen) {
            await doc.webkitExitFullscreen();
          }
          try {
            orientation?.unlock?.();
          } catch {
            // ignore
          }
        }
      } catch {
        const active = document.body.classList.toggle('mobile-immersive');
        window.dispatchEvent(new Event('resize'));
        updateFullscreenButtons();
        if (active) {
          this.showToast('Включён расширенный экран.');
        }
      }
    };

    const updateFullscreenButtons = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      const isFs = Boolean(
        document.fullscreenElement ||
          doc.webkitFullscreenElement ||
          document.body.classList.contains('mobile-immersive'),
      );
      const label = isFs ? 'Обычный экран' : 'Полный экран';
      document.getElementById('btn-fullscreen-menu')!.textContent = label;
      document.getElementById('btn-fullscreen-hud')!.textContent = label;
      document.getElementById('btn-mob-fs')!.textContent = isFs ? '⤢' : '⛶';
      document.getElementById('btn-mob-fs')!.classList.toggle('active-warn', isFs);
    };

    document.getElementById('btn-fullscreen-menu')!.addEventListener('click', () => void toggleFullscreen());
    document.getElementById('btn-fullscreen-hud')!.addEventListener('click', () => void toggleFullscreen());
    document.getElementById('btn-mob-fs')!.addEventListener('click', () => void toggleFullscreen());
    document.addEventListener('fullscreenchange', updateFullscreenButtons);
    document.addEventListener('webkitfullscreenchange', updateFullscreenButtons);

    // Mobile quick camera cycle & drawer toggle
    const camCycle: CameraMode[] = ['booth1', 'booth2', 'overhead', 'corner', 'chase', 'free'];
    document.getElementById('btn-mob-cam')!.addEventListener('click', () => {
      const idx = camCycle.indexOf(this.currentCameraMode);
      const next = camCycle[(idx + 1) % camCycle.length];
      this.setActiveCameraButton(next);
      this.handlers.onCameraChange(next);
      this.showToast(`Камера: ${next === 'booth1' ? 'Кабина 1' : next === 'booth2' ? 'Кабина 2' : next === 'overhead' ? 'Сверху' : next === 'corner' ? 'Угол' : next === 'chase' ? 'За роботом' : 'Свободная'}`, 1400);
    });

    const hudBottom = document.getElementById('hud-bottom')!;
    const drawerBtn = document.getElementById('btn-mob-drawer')!;
    drawerBtn.addEventListener('click', () => {
      const open = hudBottom.classList.toggle('drawer-open');
      drawerBtn.classList.toggle('active-warn', open);
    });

    // Mobile 3D custom upload drawer toggle
    document.getElementById('btn-toggle-custom')?.addEventListener('click', () => {
      const box = document.getElementById('custom-upload-box');
      if (box) {
        const open = box.classList.toggle('open');
        document.getElementById('btn-toggle-custom')?.classList.toggle('active-warn', open);
      }
    });

    // Class filter pills + dynamic counts
    const filterButtons = document.querySelectorAll<HTMLButtonElement>('#robot-filter-bar button');
    const counts = {
      all: ROBOT_CATALOG.length,
      light: ROBOT_CATALOG.filter((r) => r.weightClass === 'light').length,
      medium: ROBOT_CATALOG.filter((r) => !r.weightClass || r.weightClass === 'medium' || r.weightClass === 'legend').length,
      heavy: ROBOT_CATALOG.filter((r) => r.weightClass === 'heavy').length,
    };
    filterButtons.forEach((btn) => {
      const f = (btn.dataset.filter ?? 'all') as 'all' | 'light' | 'medium' | 'heavy';
      const label = f === 'all' ? 'Все' : f === 'light' ? 'Лёгкие' : f === 'medium' ? 'Универсал' : 'Тяжёлые';
      btn.textContent = `${label} (${counts[f]})`;
      btn.addEventListener('click', () => {
        this.robotFilter = f;
        filterButtons.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const activeSpec = ROBOT_CATALOG.find((r) => r.id === this.selectedRobotId) ?? ROBOT_CATALOG[0];
        this.renderRobotList(activeSpec);
      });
    });

    // Calibration modal triggers
    document.getElementById('btn-open-cal')!.addEventListener('click', () => this.openCalibration());
    document.getElementById('btn-cal-hud')!.addEventListener('click', () => this.openCalibration());
    document.getElementById('btn-close-cal')!.addEventListener('click', () => this.closeCalibration());
    document.getElementById('btn-cal-reset')!.addEventListener('click', () => {
      this.input.resetConfig();
      this.syncCalibrationFields();
    });
    document.getElementById('btn-cal-save')!.addEventListener('click', () => {
      this.saveCalibrationFields();
      this.closeCalibration();
    });

    for (const [id, labelId] of [
      ['cal-expo', 'cal-expo-val'],
      ['cal-dr', 'cal-dr-val'],
      ['cal-dz', 'cal-dz-val'],
    ]) {
      const inp = document.getElementById(id) as HTMLInputElement;
      inp.addEventListener('input', () => {
        document.getElementById(labelId)!.textContent = Number(inp.value).toFixed(2);
      });
    }

    // Custom 3D model + JSON upload
    const modelInp = document.getElementById('custom-model-input') as HTMLInputElement;
    modelInp.addEventListener('change', async () => {
      const file = modelInp.files?.[0];
      if (!file) return;
      try {
        await this.handlers.onCustomModelSelected(file);
        document.getElementById('custom-model-status')!.textContent = `Загружена модель: ${file.name}`;
      } catch (err) {
        document.getElementById('custom-model-status')!.textContent = `Ошибка загрузки: ${(err as Error).message}`;
      }
    });

    const jsonInp = document.getElementById('custom-json-input') as HTMLInputElement;
    jsonInp.addEventListener('change', async () => {
      const file = jsonInp.files?.[0];
      if (!file) return;
      try {
        await this.handlers.onCustomJsonSelected(file);
        document.getElementById('custom-model-status')!.textContent = `Применён конфиг ТТХ: ${file.name}`;
      } catch (err) {
        document.getElementById('custom-model-status')!.textContent = `Ошибка JSON: ${(err as Error).message}`;
      }
    });

    document.getElementById('btn-export-json')!.addEventListener('click', () => {
      const spec = ROBOT_CATALOG.find((r) => r.id === this.selectedRobotId) ?? ROBOT_CATALOG[0];
      const blob = new Blob([JSON.stringify(spec, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${spec.id}-config.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    // PvP buttons
    document.getElementById('btn-create-room')!.addEventListener('click', () => {
      const url = (document.getElementById('pvp-server-url') as HTMLInputElement).value.trim();
      this.handlers.onCreateRoom(url);
    });
    document.getElementById('btn-join-room')!.addEventListener('click', () => {
      const url = (document.getElementById('pvp-server-url') as HTMLInputElement).value.trim();
      const code = (document.getElementById('pvp-room-code') as HTMLInputElement).value.trim().toUpperCase();
      this.handlers.onJoinRoom(url, code);
    });
    document.getElementById('btn-pvp-ready')?.addEventListener('click', () => {
      this.handlers.onTogglePvpReady();
    });
    const pvpFormatSelect = document.getElementById('pvp-format-select') as HTMLSelectElement | null;
    pvpFormatSelect?.addEventListener('change', () => {
      this.handlers.onSelectPvpFormat(pvpFormatSelect.value as MatchFormat);
    });

    // Result modal buttons
    document.getElementById('btn-rematch')!.addEventListener('click', () => {
      this.resultEl.classList.add('hidden');
      this.handlers.onRematch();
    });
    document.getElementById('btn-result-hangar')!.addEventListener('click', () => {
      this.resultEl.classList.add('hidden');
      this.handlers.onReturnToMenu();
    });
  }

  private renderRobotList(activeSpec: RobotSpec): void {
    const list = document.getElementById('robot-list')!;
    list.innerHTML = '';
    const filtered = ROBOT_CATALOG.filter((r) => {
      if (this.robotFilter === 'all') return true;
      if (this.robotFilter === 'medium') return !r.weightClass || r.weightClass === 'medium' || r.weightClass === 'legend';
      return r.weightClass === this.robotFilter;
    });
    for (const r of filtered) {
      const btn = document.createElement('button');
      btn.className = 'robot-item' + (r.id === activeSpec.id ? ' active' : '');
      btn.innerHTML = `<div class="r-name">${r.name}</div><div class="r-sub">${r.subtitle}</div>`;
      btn.addEventListener('click', () => {
        this.selectedRobotId = r.id;
        list.querySelectorAll('.robot-item').forEach((el) => el.classList.remove('active'));
        btn.classList.add('active');
        this.updateComplianceNote(r);
        this.handlers.onSelectPlayerRobot(r.id);
      });
      list.appendChild(btn);
    }
  }

  updateComplianceNote(spec: RobotSpec): void {
    const rawEKJ = computeWeaponEnergyJ(spec.weaponInertiaKgM2, spec.weaponMaxRpm) / 1000;
    const cls = spec.weightClass === 'light' ? 'Лёгкий' : spec.weightClass === 'heavy' ? 'Тяжёлый' : 'Универсал';
    const note = document.getElementById('compliance-note')!;
    const energyStr = rawEKJ > 0.1 ? ` · ${rawEKJ.toFixed(1)} кДж` : '';
    note.textContent = `${spec.name} (${cls}) · ${spec.massKg.toFixed(0)} кг · ${spec.maxHp} HP · ${spec.maxSpeedMps.toFixed(1)} м/с${energyStr}`;
    note.style.color = '#86efac';
  }

  setPvpStatus(text: string): void {
    document.getElementById('pvp-status')!.textContent = text;
  }

  private setLaunchButtonState(enabled: boolean, label = 'В БОЙ'): void {
    const btn = document.getElementById('btn-start-match') as HTMLButtonElement | null;
    if (!btn) return;
    btn.disabled = !enabled;
    btn.textContent = label;
  }

  updatePvpLobbyControls(opts: {
    inRoom: boolean;
    isHost: boolean;
    localReady: boolean;
    canStart: boolean;
    startBlockReason?: string;
    matchFormat: MatchFormat;
  }): void {
    const bar = document.getElementById('pvp-lobby-bar');
    const formatWrap = document.getElementById('pvp-format-wrap');
    const formatSelect = document.getElementById('pvp-format-select') as HTMLSelectElement | null;
    const readyBtn = document.getElementById('btn-pvp-ready') as HTMLButtonElement | null;
    if (!bar || !formatWrap || !readyBtn) return;

    bar.classList.toggle('hidden', !opts.inRoom);
    if (!opts.inRoom) {
      this.setLaunchButtonState(true);
      return;
    }

    formatWrap.classList.toggle('hidden', !opts.isHost);
    if (formatSelect && formatSelect.value !== opts.matchFormat) {
      formatSelect.value = opts.matchFormat;
    }

    readyBtn.classList.toggle('hidden', opts.isHost);
    if (!opts.isHost) {
      readyBtn.classList.toggle('ready-active', opts.localReady);
      readyBtn.textContent = opts.localReady ? '✅ Готово' : 'Готово';
    }

    if (this.selectedMode === 'pvp') {
      if (opts.isHost) {
        this.setLaunchButtonState(opts.canStart, opts.canStart ? 'В БОЙ' : opts.startBlockReason ?? 'ЖДЁМ ГОТОВНОСТЬ');
      } else {
        this.setLaunchButtonState(false, 'ЖДЁМ ХОСТА');
      }
    }
  }

  setActiveCameraButton(mode: CameraMode): void {
    this.currentCameraMode = mode;
    document.querySelectorAll<HTMLButtonElement>('#cam-bar button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.cam === mode);
    });
  }

  private showToast(text: string, durationMs = 3800): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.remove('hidden');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
    }, durationMs);
  }

  showMenu(): void {
    this.menuEl.classList.remove('hidden');
    this.hudEl.classList.add('hidden');
    this.resultEl.classList.add('hidden');
    this.touchControls.setVisible(false);
    document.getElementById('hud-bottom')?.classList.remove('drawer-open');
  }

  showMatchHud(): void {
    this.menuEl.classList.add('hidden');
    this.hudEl.classList.remove('hidden');
    this.resultEl.classList.add('hidden');
    this.renderedSlotsKey = '';
    this.touchControls.setVisible(true);

    const isTraining = this.selectedMode === 'training';
    document.getElementById('btn-reset-training')!.classList.toggle('hidden', !isTraining);
    document.getElementById('btn-tapout')!.classList.toggle('hidden', isTraining);
  }

  private ensureSlotCards(slots: SlotId[], matchFormat: MatchFormat = 'ffa'): void {
    const key = `${matchFormat}:${slots.join(',')}`;
    if (key === this.renderedSlotsKey) return;
    this.renderedSlotsKey = key;

    const leftContainer = document.getElementById('hud-teams-left')!;
    const rightContainer = document.getElementById('hud-teams-right')!;
    leftContainer.innerHTML = '';
    rightContainer.innerHTML = '';

    const leftSlots = slots.filter((s) => getSlotTeam(s) === 'A');
    const rightSlots = slots.filter((s) => getSlotTeam(s) === 'B');
    const isThree = leftSlots.length >= 3 || rightSlots.length >= 3;
    leftContainer.classList.toggle('compact-3', isThree);
    rightContainer.classList.toggle('compact-3', isThree);

    if (isTeamFormat(matchFormat)) {
      const lblA = document.createElement('div');
      lblA.className = 'team-group-label team-a';
      lblA.textContent = 'КОМАНДА А';
      leftContainer.appendChild(lblA);

      const lblB = document.createElement('div');
      lblB.className = 'team-group-label team-b';
      lblB.textContent = 'КОМАНДА Б';
      rightContainer.appendChild(lblB);
    }

    const makeCard = (slot: SlotId): HTMLElement => {
      const energyFillClass = slot === 'red' || slot === 'yellow' ? 'amber' : 'cyan';
      const card = document.createElement('div');
      card.className = `team-card ${slot}`;
      card.id = `hud-card-${slot}`;
      card.innerHTML = `
        <div class="team-header">
          <span class="team-name" id="hud-${slot}-name">${SLOT_LABELS[slot].toUpperCase()}</span>
          <span class="team-hp" id="hud-${slot}-hp">100%</span>
        </div>
        <div class="bar-track"><div class="bar-fill ${slot}" id="hud-${slot}-hp-bar"></div></div>
        <div class="telemetry-row">
          <span id="hud-${slot}-energy">0.0 / 10.0 кДж</span>
          <span id="hud-${slot}-rpm">0 об/мин</span>
          <span id="hud-${slot}-speed">0.0 м/с</span>
        </div>
        <div class="bar-track energy"><div class="bar-fill ${energyFillClass}" id="hud-${slot}-energy-bar"></div></div>
      `;
      return card;
    };

    for (const slot of slots) {
      const card = makeCard(slot);
      if (getSlotTeam(slot) === 'A') {
        leftContainer.appendChild(card);
      } else {
        rightContainer.appendChild(card);
      }
    }
  }

  private updateSlotCard(t: RobotTelemetry): void {
    const card = document.getElementById(`hud-card-${t.id}`);
    if (!card) return;
    card.classList.toggle('eliminated', t.eliminated);
    document.getElementById(`hud-${t.id}-name`)!.textContent = `${t.name} (${SLOT_LABELS[t.id]})`;
    const pct = Math.max(0, Math.round((t.hp / t.maxHp) * 100));
    document.getElementById(`hud-${t.id}-hp`)!.textContent = t.eliminated ? 'ВЫБЫЛ' : `${pct}%`;
    (document.getElementById(`hud-${t.id}-hp-bar`) as HTMLElement).style.width = `${pct}%`;
    document.getElementById(`hud-${t.id}-energy`)!.textContent = `${(t.weaponEnergyJ / 1000).toFixed(1)} кДж`;
    document.getElementById(`hud-${t.id}-rpm`)!.textContent = `${t.weaponRpm} об/мин`;
    document.getElementById(`hud-${t.id}-speed`)!.textContent = `${t.speedMps.toFixed(1)} м/с`;
    (document.getElementById(`hud-${t.id}-energy-bar`) as HTMLElement).style.width = `${Math.min(100, (t.weaponEnergyJ / HUD_MAX_ENERGY_J) * 100)}%`;
  }

  updateHud(
    state: MatchHudState,
    localInvert: boolean,
    localFailsafe: boolean,
    localNeedsSelfRight = false,
  ): void {
    const formatTime = (sec: number) => {
      const s = Math.ceil(sec);
      const mm = Math.floor(s / 60);
      const ss = s % 60;
      return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
    };

    document.getElementById('hud-timer')!.textContent =
      state.mode === 'training' ? 'ПОЛИГОН' : formatTime(state.remainingSec);

    document.getElementById('lamp-red')!.classList.toggle('on', state.signalLight === 'red');
    document.getElementById('lamp-yellow')!.classList.toggle('on', state.signalLight === 'yellow');
    document.getElementById('lamp-green')!.classList.toggle('on', state.signalLight === 'green');
    document.getElementById('hud-signal-text')!.textContent =
      state.signalLight === 'green' ? 'БОЙ' : state.signalLight === 'yellow' ? 'ГОТОВНОСТЬ' : 'СТОП';

    this.ensureSlotCards(state.activeSlots, state.matchFormat ?? 'ffa');
    for (const slot of state.activeSlots) {
      const t = state.robots[slot];
      if (t) this.updateSlotCard(t);
    }

    let banner = '';
    if (state.phase === 'countdown') {
      banner = state.countdownValue > 0 ? `ОТСЧЁТ: ${state.countdownValue}` : 'СТАРТ!';
    } else if (state.koTarget) {
      banner = `ОТСЧЁТ НОКАУТА (${SLOT_LABELS[state.koTarget].toUpperCase()}): ${Math.ceil(state.koCountdownSec)}`;
    } else if (state.pinHolder && state.pinSec >= 4.0) {
      banner = `УДЕРЖАНИЕ (${SLOT_LABELS[state.pinHolder].toUpperCase()}): ${state.pinSec.toFixed(1)} / 10.0 с — ОТПУСТИТЬ!`;
    } else if (localNeedsSelfRight && state.phase === 'fighting') {
      banner = 'РОБОТ ПЕРЕВЁРНУТ — НАЖМИТЕ [V] ИЛИ ↻';
    }

    this.bannerEl.classList.toggle('hidden', banner.length === 0);
    if (banner) this.bannerEl.textContent = banner;

    const diag = this.input.getDiagnostic();
    const rcPill = document.getElementById('pill-rc')!;
    rcPill.textContent = diag.connected ? `Пульт: ${diag.name.slice(0, 24)}` : 'Пульт: клавиатура';

    const invBtn = document.getElementById('btn-invert')!;
    invBtn.textContent = localInvert ? 'Инверсия [I]: ВКЛ' : 'Инверсия [I]: ВЫКЛ';
    invBtn.classList.toggle('active-warn', localInvert);

    const fsBtn = document.getElementById('btn-failsafe')!;
    fsBtn.textContent = localFailsafe ? 'Failsafe [F]: ПОТЕРЯ СВЯЗИ!' : 'Failsafe [F]: НОРМА';
    fsBtn.classList.toggle('danger', localFailsafe);

    const srBtn = document.getElementById('btn-selfright');
    srBtn?.classList.toggle('active-warn', localNeedsSelfRight);

    this.touchControls.syncState(localInvert, localNeedsSelfRight);

    if (state.phase === 'finished' && state.result) {
      this.touchControls.setVisible(false);
      this.showResultModal(state);
    }
  }

  private showResultModal(state: MatchHudState): void {
    if (!this.resultEl.classList.contains('hidden') || !state.result) return;
    const res = state.result;
    document.getElementById('result-title')!.textContent =
      res.winner === 'draw'
        ? 'НИЧЬЯ'
        : res.winnerTeam
          ? `ПОБЕДА: КОМАНДА ${res.winnerTeam === 'A' ? 'А (КРАСНЫЕ)' : 'Б (СИНИЕ)'}`
          : `ПОБЕДА: ${SLOT_LABELS[res.winner].toUpperCase()} УГОЛ`;
    document.getElementById('result-reason')!.textContent = res.reason;

    const judgesEl = document.getElementById('result-judges')!;
    if (res.judges && res.judges.length > 0) {
      judgesEl.classList.remove('hidden');
      const rows = res.judges
        .map(
          (j) =>
            `<tr><td>Судья ${j.judgeIndex}</td><td>${j.redDamage} / ${j.redControl} / ${j.redAggression}</td><td>${j.blueDamage} / ${j.blueControl} / ${j.blueAggression}</td></tr>`,
        )
        .join('');
      judgesEl.innerHTML = `<table><thead><tr><th>Судья</th><th>Красный (Повр/Упр/Акт)</th><th>Синий (Повр/Упр/Акт)</th></tr></thead><tbody>${rows}</tbody></table>`;
    } else {
      judgesEl.classList.add('hidden');
    }

    this.resultEl.classList.remove('hidden');
  }

  private openCalibration(): void {
    this.syncCalibrationFields();
    this.calEl.classList.remove('hidden');
    if (this.calPollHandle === null) {
      const tick = () => {
        if (this.calEl.classList.contains('hidden')) {
          this.calPollHandle = null;
          return;
        }
        this.renderLiveAxes();
        this.calPollHandle = requestAnimationFrame(tick);
      };
      this.calPollHandle = requestAnimationFrame(tick);
    }
  }

  private closeCalibration(): void {
    this.calEl.classList.add('hidden');
  }

  private syncCalibrationFields(): void {
    const cfg = this.input.getConfig();
    (document.getElementById('cal-mixer') as HTMLSelectElement).value = cfg.mixer;
    (document.getElementById('cal-axis-throttle') as HTMLInputElement).value = String(cfg.mapping.throttleAxis);
    (document.getElementById('cal-axis-steer') as HTMLInputElement).value = String(cfg.mapping.steerAxis);
    (document.getElementById('cal-axis-weapon') as HTMLInputElement).value = String(cfg.mapping.weaponAxis);
    (document.getElementById('cal-expo') as HTMLInputElement).value = String(cfg.expo);
    (document.getElementById('cal-dr') as HTMLInputElement).value = String(cfg.dualRate);
    (document.getElementById('cal-dz') as HTMLInputElement).value = String(cfg.deadzone);
    document.getElementById('cal-expo-val')!.textContent = cfg.expo.toFixed(2);
    document.getElementById('cal-dr-val')!.textContent = cfg.dualRate.toFixed(2);
    document.getElementById('cal-dz-val')!.textContent = cfg.deadzone.toFixed(2);
    (document.getElementById('cal-rev-t') as HTMLInputElement).checked = cfg.mapping.reverseThrottle;
    (document.getElementById('cal-rev-s') as HTMLInputElement).checked = cfg.mapping.reverseSteer;
    (document.getElementById('cal-rev-w') as HTMLInputElement).checked = cfg.mapping.reverseWeapon;
    (document.getElementById('cal-auto-inv') as HTMLInputElement).checked = cfg.autoInvertOnFlip;
  }

  private saveCalibrationFields(): void {
    const prev = this.input.getConfig();
    this.input.setConfig({
      mixer: (document.getElementById('cal-mixer') as HTMLSelectElement).value as MixerMode,
      expo: Number((document.getElementById('cal-expo') as HTMLInputElement).value),
      dualRate: Number((document.getElementById('cal-dr') as HTMLInputElement).value),
      deadzone: Number((document.getElementById('cal-dz') as HTMLInputElement).value),
      autoInvertOnFlip: (document.getElementById('cal-auto-inv') as HTMLInputElement).checked,
      mapping: {
        ...prev.mapping,
        throttleAxis: Number((document.getElementById('cal-axis-throttle') as HTMLInputElement).value),
        steerAxis: Number((document.getElementById('cal-axis-steer') as HTMLInputElement).value),
        weaponAxis: Number((document.getElementById('cal-axis-weapon') as HTMLInputElement).value),
        reverseThrottle: (document.getElementById('cal-rev-t') as HTMLInputElement).checked,
        reverseSteer: (document.getElementById('cal-rev-s') as HTMLInputElement).checked,
        reverseWeapon: (document.getElementById('cal-rev-w') as HTMLInputElement).checked,
      },
    });
  }

  private renderLiveAxes(): void {
    const diag = this.input.getDiagnostic();
    document.getElementById('cal-pad-name')!.textContent = diag.connected
      ? `Устройство: ${diag.name}`
      : 'RC-пульт или геймпад не обнаружен — шевельните стиками после подключения USB';

    const listEl = document.getElementById('cal-axes-list')!;
    if (!diag.connected) {
      listEl.innerHTML = '<div class="muted">Нет активных осей.</div>';
      return;
    }

    listEl.innerHTML = diag.axes
      .slice(0, 8)
      .map((val, idx) => {
        const pct = ((val + 1) * 0.5) * 100;
        const left = Math.min(50, pct);
        const width = Math.abs(pct - 50);
        return `<div class="axis-row">
          <span>Ось ${idx}</span>
          <div class="axis-bar"><div class="axis-fill" style="left:${left}%;width:${width}%"></div></div>
          <span>${val.toFixed(2)}</span>
        </div>`;
      })
      .join('');
  }
}
