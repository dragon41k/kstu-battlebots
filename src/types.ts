export type WeaponType =
  | 'vert_spinner'
  | 'horiz_spinner'
  | 'flipper'
  | 'wedge'
  | 'hammer'
  | 'flamethrower'
  | 'dash_ram'
  | 'hammersaw'
  | 'crusher'
  | 'lifter'
  | 'lifter_spinner'
  | 'punch_drum';

export type WeightClass = 'light' | 'medium' | 'heavy' | 'legend';

export type ArenaId = 'mega_18x18' | 'expanded_obstacles' | 'kstu_official';

export type GameMode = 'training' | 'ai' | 'pvp';

export type CameraMode = 'booth1' | 'booth2' | 'overhead' | 'corner' | 'chase' | 'free';

export type MixerMode = 'arcade' | 'tank';

export type SignalLightState = 'red' | 'yellow' | 'green';

export type SlotId = 'red' | 'blue' | 'green' | 'yellow' | 'purple' | 'cyan';

export type TeamId = 'A' | 'B';

export type MatchFormat = 'ffa' | 'team_2v2' | 'team_3v3';

export const ALL_SLOTS: SlotId[] = ['red', 'blue', 'green', 'yellow', 'purple', 'cyan'];

export const SLOT_LABELS: Record<SlotId, string> = {
  red: 'Красный',
  blue: 'Синий',
  green: 'Зелёный',
  yellow: 'Жёлтый',
  purple: 'Фиолетовый',
  cyan: 'Бирюзовый',
};

export function getSlotTeam(slot: SlotId): TeamId {
  return slot === 'red' || slot === 'green' || slot === 'purple' ? 'A' : 'B';
}

export function isTeamFormat(format: MatchFormat | undefined): boolean {
  return format === 'team_2v2' || format === 'team_3v3';
}

export interface RosterEntry {
  slot: SlotId;
  robotId: string;
  ready?: boolean;
}

export type MatchPhase =
  | 'menu'
  | 'countdown'
  | 'fighting'
  | 'paused'
  | 'finished';

export interface RobotDimensions {
  width: number;  // X axis (m) <= 1.5
  length: number; // Z axis (m) <= 1.5
  height: number; // Y axis (m) <= 1.2
}

export interface RobotSpec {
  id: string;
  name: string;
  subtitle: string;
  weaponType: WeaponType;
  modelUrl: string;
  massKg: number;            // <= 54.4 kg per KSTU Rule 4.2
  dimensions: RobotDimensions;
  maxSpeedMps: number;       // m/s on steel floor
  driveForceN: number;       // forward/reverse force
  turnTorqueNm: number;      // yaw torque
  weaponInertiaKgM2: number; // I for E = 0.5 * I * omega^2
  weaponMaxRpm: number;      // capped so E <= 10,000 J (Rule 4.7)
  weaponSpinUpSec: number;   // time to full RPM
  weaponCoastDownSec: number;// <= 60 s (Rule 4.8)
  flipperImpulseNs: number;  // for flipper / lifter / hammer / dash
  maxHp: number;
  accentHex: string;
  fullBody360?: boolean;     // true for full-body shell spinners
  invertible?: boolean;      // true if robot can drive inverted (wheels on top too, e.g. Tombstone)
  recoilScale?: number;
  gyroScale?: number;
  omniDrive?: boolean;
  highClearance?: boolean;
  weightClass?: WeightClass;
  weaponCooldownSec?: number;
  weaponDamage?: number;
}

export interface ControlInput {
  throttle: number;  // -1..+1 forward/back (or left track in tank mode)
  steer: number;     // -1..+1 right/left (or right track in tank mode)
  strafe?: number;   // -1..+1 lateral strafe for omniDrive (Shatter!)
  weapon: number;    // 0..1 spinner throttle or >=0.5 flipper trigger
  invertDrive: boolean;
  failsafe: boolean;
  selfRight?: boolean; // one-shot self-righting pulse (SRIMECH)
}

export interface ChannelMapping {
  throttleAxis: number;
  steerAxis: number;
  weaponAxis: number;
  invertSwitchButton: number;
  failsafeButton: number;
  reverseThrottle: boolean;
  reverseSteer: boolean;
  reverseWeapon: boolean;
}

export interface CalibrationConfig {
  mixer: MixerMode;
  expo: number;       // 0..0.85
  dualRate: number;   // 0.3..1.0
  deadzone: number;   // 0.01..0.25
  autoInvertOnFlip: boolean;
  mapping: ChannelMapping;
}

export interface RobotTelemetry {
  id: SlotId;
  name: string;
  hp: number;
  maxHp: number;
  speedMps: number;
  weaponRpm: number;
  weaponMaxRpm: number;
  weaponEnergyJ: number; // 0..10000 J
  weaponActive: boolean;
  inverted: boolean;
  failsafe: boolean;
  eliminated: boolean;
  immobilizedSec: number;
  pinningSec: number;
  damageDealt: number;
  controlSec: number;
  aggressionHits: number;
}

export interface JudgeBreakdown {
  judgeIndex: number;
  redDamage: number;     // out of 4
  blueDamage: number;
  redControl: number;    // out of 3
  blueControl: number;
  redAggression: number; // out of 2
  blueAggression: number;
}

export interface MatchResult {
  winner: SlotId | 'draw';
  winnerTeam?: TeamId;
  reason: string;
  judges?: JudgeBreakdown[];
  redTotal?: number;
  blueTotal?: number;
}

export interface MatchHudState {
  phase: MatchPhase;
  mode: GameMode;
  matchFormat?: MatchFormat;
  signalLight: SignalLightState;
  countdownValue: number; // 3, 2, 1, 0
  remainingSec: number;   // 180 -> 0
  activeSlots: SlotId[];
  koTarget: SlotId | null;
  koCountdownSec: number; // 10 -> 0
  pinHolder: SlotId | null;
  pinSec: number;         // 0 -> 10
  pinWarnings: Record<SlotId, number>;
  robots: Partial<Record<SlotId, RobotTelemetry>>;
  result: MatchResult | null;
}

export interface TransformSnapshot {
  p: [number, number, number];
  q: [number, number, number, number];
  lv: [number, number, number];
  av: [number, number, number];
  wAngle: number;
  wLift: number;
  wheelAngle: number;
  wheelAngleR?: number;
}

export interface NetStatePacket {
  type: 'state';
  seq: number;
  transforms: Partial<Record<SlotId, TransformSnapshot>>;
  hud: MatchHudState;
  sparks?: Array<{ x: number; y: number; z: number; count: number }>;
}

export const PVP_PROTOCOL_VERSION = 4;

export type NetMessage =
  | { type: 'create_room'; robotId: string; protocol?: number }
  | { type: 'room_created'; code: string; slot: SlotId; players: RosterEntry[]; matchFormat?: MatchFormat }
  | { type: 'join_room'; code: string; robotId: string; protocol?: number }
  | { type: 'room_joined'; code: string; slot: SlotId; players: RosterEntry[]; matchFormat?: MatchFormat }
  | { type: 'room_players'; players: RosterEntry[]; matchFormat?: MatchFormat }
  | { type: 'select_robot'; robotId: string }
  | { type: 'set_ready'; ready: boolean }
  | { type: 'set_format'; matchFormat: MatchFormat }
  | { type: 'start_match'; roster: RosterEntry[]; arenaId?: ArenaId; matchFormat?: MatchFormat }
  | { type: 'tap_out'; slot?: SlotId }
  | { type: 'input'; slot?: SlotId; input: ControlInput }
  | NetStatePacket
  | { type: 'rematch' }
  | { type: 'peer_left'; slot: SlotId }
  | { type: 'error'; message: string };
