import { ControlInput, NetMessage, NetStatePacket } from '../types';

export interface MultiplayerCallbacks {
  onStatus: (text: string) => void;
  onRoomCreated: (code: string) => void;
  onRoomJoined: (code: string, hostRobotId: string) => void;
  onPeerJoined: (guestRobotId: string) => void;
  onPeerRobot: (robotId: string) => void;
  onStartMatch: (hostRobotId: string, guestRobotId: string) => void;
  onRemoteInput: (input: ControlInput) => void;
  onRemoteState: (packet: NetStatePacket) => void;
  onRematch: () => void;
  onPeerLeft: () => void;
  onError: (message: string) => void;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private role: 'host' | 'guest' | null = null;
  private roomCode: string | null = null;
  private callbacks: MultiplayerCallbacks;

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;
  }

  getRole(): 'host' | 'guest' | null {
    return this.role;
  }

  getRoomCode(): string | null {
    return this.roomCode;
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
        this.role = 'host';
        this.roomCode = msg.code;
        this.callbacks.onRoomCreated(msg.code);
        break;
      case 'room_joined':
        this.role = 'guest';
        this.roomCode = msg.code;
        this.callbacks.onRoomJoined(msg.code, msg.hostRobotId);
        break;
      case 'peer_joined':
        this.callbacks.onPeerJoined(msg.guestRobotId);
        break;
      case 'peer_robot':
        this.callbacks.onPeerRobot(msg.robotId);
        break;
      case 'start_match':
        this.callbacks.onStartMatch(msg.hostRobotId, msg.guestRobotId);
        break;
      case 'input':
        this.callbacks.onRemoteInput(msg.input);
        break;
      case 'state':
        this.callbacks.onRemoteState(msg);
        break;
      case 'rematch':
        this.callbacks.onRematch();
        break;
      case 'peer_left':
        this.callbacks.onPeerLeft();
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
    this.send({ type: 'create_room', robotId });
  }

  async joinRoom(serverUrl: string, code: string, robotId: string): Promise<void> {
    await this.connect(serverUrl);
    this.send({ type: 'join_room', code, robotId });
  }

  sendSelectRobot(robotId: string): void {
    this.send({ type: 'select_robot', robotId });
  }

  sendStartMatch(hostRobotId: string, guestRobotId: string): void {
    this.send({ type: 'start_match', hostRobotId, guestRobotId });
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
    this.role = null;
    this.roomCode = null;
  }
}
