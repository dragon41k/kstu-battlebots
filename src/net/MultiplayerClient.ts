import {
  ArenaId,
  ControlInput,
  MatchFormat,
  NetMessage,
  NetStatePacket,
  PVP_PROTOCOL_VERSION,
  RosterEntry,
  SlotId,
} from '../types';

export interface MultiplayerCallbacks {
  onStatus: (text: string) => void;
  onRoomCreated: (code: string, slot: SlotId, players: RosterEntry[], matchFormat: MatchFormat) => void;
  onRoomJoined: (code: string, slot: SlotId, players: RosterEntry[], matchFormat: MatchFormat) => void;
  onRoomPlayers: (players: RosterEntry[], matchFormat: MatchFormat) => void;
  onStartMatch: (roster: RosterEntry[], arenaId: ArenaId, matchFormat: MatchFormat) => void;
  onRemoteInput: (slot: SlotId, input: ControlInput) => void;
  onRemoteTapOut?: (slot: SlotId) => void;
  onRemoteState: (packet: NetStatePacket) => void;
  onRematch: () => void;
  onPeerLeft: (slot: SlotId) => void;
  onError: (message: string) => void;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private slot: SlotId | null = null;
  private roomCode: string | null = null;
  private players: RosterEntry[] = [];
  private matchFormat: MatchFormat = 'ffa';
  private callbacks: MultiplayerCallbacks;

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;
  }

  getSlot(): SlotId | null {
    return this.slot;
  }

  isHost(): boolean {
    return this.slot === 'red';
  }

  getRoomCode(): string | null {
    return this.roomCode;
  }

  getPlayers(): RosterEntry[] {
    return this.players;
  }

  getMatchFormat(): MatchFormat {
    return this.matchFormat;
  }

  isLocalReady(): boolean {
    if (!this.slot) return false;
    if (this.slot === 'red') return true;
    return Boolean(this.players.find((p) => p.slot === this.slot)?.ready);
  }

  areAllGuestsReady(): boolean {
    const guests = this.players.filter((p) => p.slot !== 'red');
    return guests.length > 0 && guests.every((g) => Boolean(g.ready));
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private connect(url: string): Promise<void> {
    this.disconnect();
    return new Promise((resolve, reject) => {
      try {
        const ws = new WebSocket(url);
        this.ws = ws;
        ws.onopen = () => {
          this.callbacks.onStatus('Подключено к серверу PvP');
          resolve();
        };
        ws.onerror = () => {
          this.callbacks.onError('Не удалось подключиться к WebSocket-серверу');
          reject(new Error('WebSocket error'));
        };
        ws.onclose = () => {
          this.callbacks.onStatus('Отключено от сервера');
        };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(String(ev.data)) as NetMessage;
            this.handleMessage(msg);
          } catch {
            // ignore malformed packet
          }
        };
      } catch (err) {
        reject(err);
      }
    });
  }

  private handleMessage(msg: NetMessage): void {
    switch (msg.type) {
      case 'room_created':
        this.slot = msg.slot;
        this.roomCode = msg.code;
        this.players = msg.players;
        this.matchFormat = msg.matchFormat ?? 'ffa';
        this.callbacks.onRoomCreated(msg.code, msg.slot, msg.players, this.matchFormat);
        break;
      case 'room_joined':
        this.slot = msg.slot;
        this.roomCode = msg.code;
        this.players = msg.players;
        this.matchFormat = msg.matchFormat ?? 'ffa';
        this.callbacks.onRoomJoined(msg.code, msg.slot, msg.players, this.matchFormat);
        break;
      case 'room_players':
        this.players = msg.players;
        if (msg.matchFormat) this.matchFormat = msg.matchFormat;
        this.callbacks.onRoomPlayers(msg.players, this.matchFormat);
        break;
      case 'start_match':
        this.callbacks.onStartMatch(
          msg.roster,
          msg.arenaId ?? 'expanded_obstacles',
          msg.matchFormat ?? this.matchFormat,
        );
        break;
      case 'input':
        if (msg.slot) {
          this.callbacks.onRemoteInput(msg.slot, msg.input);
        }
        break;
      case 'tap_out':
        if (msg.slot) {
          this.callbacks.onRemoteTapOut?.(msg.slot);
        }
        break;
      case 'state':
        this.callbacks.onRemoteState(msg);
        break;
      case 'rematch':
        this.callbacks.onRematch();
        break;
      case 'peer_left':
        this.callbacks.onPeerLeft(msg.slot);
        break;
      case 'error':
        this.callbacks.onError(msg.message);
        break;
    }
  }

  private send(msg: NetMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  async createRoom(serverUrl: string, robotId: string): Promise<void> {
    await this.connect(serverUrl);
    this.send({ type: 'create_room', robotId, protocol: PVP_PROTOCOL_VERSION });
  }

  async joinRoom(serverUrl: string, code: string, robotId: string): Promise<void> {
    await this.connect(serverUrl);
    this.send({ type: 'join_room', code, robotId, protocol: PVP_PROTOCOL_VERSION });
  }

  sendTapOut(): void {
    this.send({ type: 'tap_out' });
  }

  sendSelectRobot(robotId: string): void {
    this.send({ type: 'select_robot', robotId });
  }

  sendSetReady(ready: boolean): void {
    this.send({ type: 'set_ready', ready });
  }

  sendSetFormat(matchFormat: MatchFormat): void {
    this.send({ type: 'set_format', matchFormat });
  }

  sendStartMatch(roster: RosterEntry[], arenaId: ArenaId, matchFormat: MatchFormat = this.matchFormat): void {
    this.send({ type: 'start_match', roster, arenaId, matchFormat });
  }

  sendGuestInput(input: ControlInput): void {
    this.send({ type: 'input', input });
  }

  sendHostState(packet: NetStatePacket): void {
    this.send(packet);
  }

  sendRematch(): void {
    this.send({ type: 'rematch' });
  }

  disconnect(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.slot = null;
    this.roomCode = null;
    this.players = [];
    this.matchFormat = 'ffa';
  }
}
