import { InputManager } from '../input/InputManager';
import {
  clampWeaponRpmToKstuLimit,
  computeWeaponEnergyJ,
  KSTU_MAX_MASS_KG,
  ROBOT_CATALOG,
} from '../robot/RobotCatalog';
import {
  CameraMode,
  GameMode,
  MatchHudState,
  MixerMode,
  RobotSpec,
} from '../types';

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
  onSelectMode: (mode: GameMode) => void;
  onSelectPlayerRobot: (robotId: string) => void;
  onSelectOpponentRobot: (robotId: string) => void;
  onCustomModelSelected: (file: File) => Promise<void>;
  onCustomJsonSelected: (file: File) => Promise<void>;
  onCreateRoom: (serverUrl: string) => void;
  onJoinRoom: (serverUrl: string, code: string) => void;
}

export class UIManager {
  private input: InputManager;
  private handlers: UIHandlers;

  private hudEl = document.getElementById('hud')!;
  private menuEl = document.getElementById('menu-overlay')!;
  private calEl = document.getElementById('cal-modal')!;
  private resultEl = document.getElementById('result-modal')!;
  private bannerEl = document.getElementById('hud-banner')!;

  private selectedMode: GameMode = 'training';
  private selectedRobotId = ROBOT_CATALOG[0].id;
  private calPollHandle: number | null = null;

  constructor(input: InputManager, handlers: UIHandlers) {
    this.input = input;
    this.handlers = handlers;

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
    // Mode tabs
    document.querySelectorAll<HTMLButtonElement>('#mode-tabs button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as GameMode;
        this.selectedMode = mode;
        document.querySelectorAll('#mode-tabs button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('ai-options')!.classList.toggle('hidden', mode !== 'ai');
        document.getElementById('pvp-options')!.classList.toggle('hidden', mode !== 'pvp');
        this.handlers.onSelectMode(mode);
      });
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
    document.getElementById('btn-reset-training')!.addEventListener('click', () => this.handlers.onResetTraining());
    document.getElementById('btn-tapout')!.addEventListener('click', () => this.handlers.onTapOut());
    document.getElementById('btn-menu-return')!.addEventListener('click', () => this.handlers.onReturnToMenu());
    document.getElementById('btn-mute')!.addEventListener('click', () => {
      const muted = this.handlers.onToggleMute();
      document.getElementById('btn-mute')!.textContent = muted ? 'Звук: ВЫКЛ' : 'Звук: ВКЛ';
    });

    const toggleFullscreen = async () => {
      try {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        } else {
          await document.exitFullscreen();
        }
      } catch {
        // ignore fullscreen rejection
      }
    };
    const updateFullscreenButtons = () => {
      const label = document.fullscreenElement ? 'Обычный экран' : 'Полный экран';
      document.getElementById('btn-fullscreen-menu')!.textContent = label;
      document.getElementById('btn-fullscreen-hud')!.textContent = label;
    };
    document.getElementById('btn-fullscreen-menu')!.addEventListener('click', () => void toggleFullscreen());
    document.getElementById('btn-fullscreen-hud')!.addEventListener('click', () => void toggleFullscreen());
    document.addEventListener('fullscreenchange', updateFullscreenButtons);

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
    for (const r of ROBOT_CATALOG) {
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
    const cappedRpm = clampWeaponRpmToKstuLimit(spec.weaponInertiaKgM2, spec.weaponMaxRpm);
    const eKJ = (computeWeaponEnergyJ(spec.weaponInertiaKgM2, cappedRpm) / 1000).toFixed(2);
    const massOk = spec.massKg <= KSTU_MAX_MASS_KG;
    const note = document.getElementById('compliance-note')!;
    note.textContent = `Паспорт робота «${spec.name}»: масса ${spec.massKg.toFixed(1)} / 54.4 кг · энергия ${eKJ} / 10.0 кДж · ${massOk ? 'допуск КГТУ OK' : 'ПРЕВЫШЕНИЕ МАССЫ'}`;
    note.style.color = massOk ? '#86efac' : '#fca5a5';
  }

  setPvpStatus(text: string): void {
    document.getElementById('pvp-status')!.textContent = text;
  }

  setActiveCameraButton(mode: CameraMode): void {
    document.querySelectorAll<HTMLButtonElement>('#cam-bar button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.cam === mode);
    });
  }

  showMenu(): void {
    this.menuEl.classList.remove('hidden');
    this.hudEl.classList.add('hidden');
    this.resultEl.classList.add('hidden');
  }

  showMatchHud(): void {
    this.menuEl.classList.add('hidden');
    this.hudEl.classList.remove('hidden');
    this.resultEl.classList.add('hidden');

    const isTraining = this.selectedMode === 'training';
    document.getElementById('hud-blue-card')!.classList.toggle('hidden', isTraining);
    document.getElementById('btn-reset-training')!.classList.toggle('hidden', !isTraining);
    document.getElementById('btn-tapout')!.classList.toggle('hidden', isTraining);
  }

  updateHud(state: MatchHudState, localInvert: boolean, localFailsafe: boolean): void {
    const formatTime = (sec: number) => {
      const s = Math.ceil(sec);
      const mm = Math.floor(s / 60);
      const ss = s % 60;
      return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
    };

    document.getElementById('hud-timer')!.textContent =
      state.mode === 'training' ? 'ПОЛИГОН' : formatTime(state.remainingSec);

    // Signal column lamps
    document.getElementById('lamp-red')!.classList.toggle('on', state.signalLight === 'red');
    document.getElementById('lamp-yellow')!.classList.toggle('on', state.signalLight === 'yellow');
    document.getElementById('lamp-green')!.classList.toggle('on', state.signalLight === 'green');
    document.getElementById('hud-signal-text')!.textContent =
      state.signalLight === 'green' ? 'БОЙ' : state.signalLight === 'yellow' ? 'ГОТОВНОСТЬ' : 'СТОП';

    // Red corner
    document.getElementById('hud-red-name')!.textContent = state.red.name;
    const redPct = Math.round((state.red.hp / state.red.maxHp) * 100);
    document.getElementById('hud-red-hp')!.textContent = `${redPct}%`;
    (document.getElementById('hud-red-hp-bar') as HTMLElement).style.width = `${redPct}%`;
    document.getElementById('hud-red-energy')!.textContent = `${(state.red.weaponEnergyJ / 1000).toFixed(2)} / 10.0 кДж`;
    document.getElementById('hud-red-rpm')!.textContent = `${state.red.weaponRpm} об/мин`;
    document.getElementById('hud-red-speed')!.textContent = `${state.red.speedMps.toFixed(1)} м/с`;
    (document.getElementById('hud-red-energy-bar') as HTMLElement).style.width = `${Math.min(100, (state.red.weaponEnergyJ / 10_000) * 100)}%`;

    // Blue corner
    document.getElementById('hud-blue-name')!.textContent = state.blue.name;
    const bluePct = Math.round((state.blue.hp / state.blue.maxHp) * 100);
    document.getElementById('hud-blue-hp')!.textContent = `${bluePct}%`;
    (document.getElementById('hud-blue-hp-bar') as HTMLElement).style.width = `${bluePct}%`;
    document.getElementById('hud-blue-energy')!.textContent = `${(state.blue.weaponEnergyJ / 1000).toFixed(2)} / 10.0 кДж`;
    document.getElementById('hud-blue-rpm')!.textContent = `${state.blue.weaponRpm} об/мин`;
    document.getElementById('hud-blue-speed')!.textContent = `${state.blue.speedMps.toFixed(1)} м/с`;
    (document.getElementById('hud-blue-energy-bar') as HTMLElement).style.width = `${Math.min(100, (state.blue.weaponEnergyJ / 10_000) * 100)}%`;

    // Center banners (Countdown / KO / Pin)
    let banner = '';
    if (state.phase === 'countdown') {
      banner = state.countdownValue > 0 ? `ОТСЧЁТ: ${state.countdownValue}` : 'СТАРТ!';
    } else if (state.koTarget) {
      const who = state.koTarget === 'red' ? 'КРАСНЫЙ' : 'СИНИЙ';
      banner = `ОТСЧЁТ НОКАУТА (${who}): ${Math.ceil(state.koCountdownSec)}`;
    } else if (state.pinHolder && state.pinSec >= 4.0) {
      const who = state.pinHolder === 'red' ? 'КРАСНЫЙ' : 'СИНИЙ';
      banner = `УДЕРЖАНИЕ (${who}): ${state.pinSec.toFixed(1)} / 10.0 с — ОТПУСТИТЬ!`;
    }

    this.bannerEl.classList.toggle('hidden', banner.length === 0);
    if (banner) this.bannerEl.textContent = banner;

    // Status pills
    const diag = this.input.getDiagnostic();
    const rcPill = document.getElementById('pill-rc')!;
    rcPill.textContent = diag.connected ? `Пульт: ${diag.name.slice(0, 24)}` : 'Пульт: клавиатура';

    const invBtn = document.getElementById('btn-invert')!;
    invBtn.textContent = localInvert ? 'Инверсия [I]: ВКЛ' : 'Инверсия [I]: ВЫКЛ';
    invBtn.classList.toggle('active-warn', localInvert);

    const fsBtn = document.getElementById('btn-failsafe')!;
    fsBtn.textContent = localFailsafe ? 'Failsafe [F]: ПОТЕРЯ СВЯЗИ!' : 'Failsafe [F]: НОРМА';
    fsBtn.classList.toggle('danger', localFailsafe);

    if (state.phase === 'finished' && state.result) {
      this.showResultModal(state);
    }
  }

  private showResultModal(state: MatchHudState): void {
    if (!this.resultEl.classList.contains('hidden') || !state.result) return;
    const res = state.result;
    const titleMap = {
      red: 'ПОБЕДА КРАСНОГО УГЛА',
      blue: 'ПОБЕДА СИНЕГО УГЛА',
      draw: 'НИЧЬЯ',
    };
    document.getElementById('result-title')!.textContent = titleMap[res.winner];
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
