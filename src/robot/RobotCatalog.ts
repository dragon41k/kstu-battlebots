import { RobotSpec } from '../types';

export const KSTU_MAX_MASS_KG = 54.4;
export const KSTU_MAX_ENERGY_J = 10_000;
export const KSTU_MAX_DIM_XZ = 1.5;
export const KSTU_MAX_DIM_Y = 1.2;

export function computeWeaponEnergyJ(inertiaKgM2: number, rpm: number): number {
  const omega = (rpm * Math.PI * 2) / 60;
  return 0.5 * inertiaKgM2 * omega * omega;
}

export function clampWeaponRpmToKstuLimit(inertiaKgM2: number, targetRpm: number): number {
  if (inertiaKgM2 <= 0) return 0;
  const maxOmega = Math.sqrt((2 * KSTU_MAX_ENERGY_J) / inertiaKgM2);
  const maxAllowedRpm = (maxOmega * 60) / (Math.PI * 2);
  return Math.min(targetRpm, Math.floor(maxAllowedRpm));
}

export const ROBOT_CATALOG: RobotSpec[] = [
  {
    id: 'bars_v',
    name: 'БАРС-V',
    subtitle: 'Вертикальный драм-спиннер · 53,8 кг · 9,6 кДж',
    weaponType: 'vert_spinner',
    modelUrl: '/models/robot_vert_spinner.glb',
    massKg: 53.8,
    dimensions: { width: 0.74, length: 0.88, height: 0.24 },
    maxSpeedMps: 5.4,
    driveForceN: 420,
    turnTorqueNm: 145,
    weaponInertiaKgM2: 0.042,
    weaponMaxRpm: 6400, // 0.5 * 0.042 * (670.2)^2 = 9433 J <= 10 kJ
    weaponSpinUpSec: 2.8,
    weaponCoastDownSec: 24,
    flipperImpulseNs: 0,
    maxHp: 100,
    accentHex: '#dc2626',
  },
  {
    id: 'tulpar_h',
    name: 'ТУЛПАР-H',
    subtitle: 'Горизонтальный бар-андеркаттер · 52,5 кг · 9,8 кДж',
    weaponType: 'horiz_spinner',
    modelUrl: '/models/robot_horiz_spinner.glb',
    massKg: 52.5,
    dimensions: { width: 0.68, length: 0.78, height: 0.19 },
    maxSpeedMps: 5.8,
    driveForceN: 400,
    turnTorqueNm: 138,
    weaponInertiaKgM2: 0.095,
    weaponMaxRpm: 4300, // 0.5 * 0.095 * (450.3)^2 = 9632 J <= 10 kJ
    weaponSpinUpSec: 3.4,
    weaponCoastDownSec: 28,
    flipperImpulseNs: 0,
    maxHp: 95,
    accentHex: '#2563eb',
  },
  {
    id: 'berkut_f',
    name: 'БЕРКУТ-F',
    subtitle: 'Электро-флиппер · 54,0 кг · Лифт/бросок',
    weaponType: 'flipper',
    modelUrl: '/models/robot_flipper.glb',
    massKg: 54.0,
    dimensions: { width: 0.72, length: 0.90, height: 0.24 },
    maxSpeedMps: 5.5,
    driveForceN: 450,
    turnTorqueNm: 150,
    weaponInertiaKgM2: 0,
    weaponMaxRpm: 0,
    weaponSpinUpSec: 0.2,
    weaponCoastDownSec: 1,
    flipperImpulseNs: 390,
    maxHp: 110,
    accentHex: '#ea580c',
  },
  {
    id: 'titan_w',
    name: 'ТИТАН-W',
    subtitle: '4WD Тяжёлый клин-толкатель · 54,4 кг · AR500',
    weaponType: 'wedge',
    modelUrl: '/models/robot_wedge.glb',
    massKg: 54.4,
    dimensions: { width: 0.78, length: 0.87, height: 0.20 },
    maxSpeedMps: 5.2,
    driveForceN: 560,
    turnTorqueNm: 175,
    weaponInertiaKgM2: 0,
    weaponMaxRpm: 0,
    weaponSpinUpSec: 0.2,
    weaponCoastDownSec: 1,
    flipperImpulseNs: 190,
    maxHp: 135,
    accentHex: '#ca8a04',
  },
];

export function getRobotSpecById(id: string): RobotSpec {
  return ROBOT_CATALOG.find((r) => r.id === id) ?? ROBOT_CATALOG[0];
}
