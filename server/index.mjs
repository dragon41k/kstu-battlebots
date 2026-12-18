import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../dist');

const PORT = Number(process.env.PORT || 8787);
const TEAM_USER = process.env.TEAM_USER || 'kstu';
const TEAM_PASSWORD = process.env.TEAM_PASSWORD || '';
const PROTOCOL_VERSION = 4;

const ALL_SLOTS = ['red', 'blue', 'green', 'yellow', 'purple', 'cyan'];
const VALID_FORMATS = new Set(['ffa', 'team_2v2', 'team_3v3']);

function getSlotTeam(slot) {
  return slot === 'red' || slot === 'green' || slot === 'purple' ? 'A' : 'B';
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.stl': 'model/stl',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const PRIVACY_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

function timingSafeEquals(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isAuthorized(req) {
  if (!TEAM_PASSWORD) return true;
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  if (sep < 0) return false;
  const user = decoded.slice(0, sep);
  const pass = decoded.slice(sep + 1);
  return timingSafeEquals(user, TEAM_USER) && timingSafeEquals(pass, TEAM_PASSWORD);
}

function resolveStaticPath(urlPath) {
  const clean = decodeURIComponent((urlPath || '/').split('?')[0]);
  const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
  const full = path.resolve(DIST_DIR, rel);
  if (!full.startsWith(DIST_DIR)) return null;
  if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  if (!path.extname(rel)) {
    const indexFallback = path.join(DIST_DIR, 'index.html');
    if (fs.existsSync(indexFallback)) return indexFallback;
  }
  return null;
}

const server = http.createServer((req, res) => {
  const reqPath = (req.url || '/').split('?')[0];

  if (reqPath === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', ...PRIVACY_HEADERS });
    res.end('ok');
    return;
  }

  if (reqPath === '/robots.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', ...PRIVACY_HEADERS });
    res.end('User-agent: *\nDisallow: /\n');
    return;
  }

  if (!isAuthorized(req)) {
    res.writeHead(401, {
      'WWW-Authenticate': 'Basic realm="KSTU BattleBots Private"',
      'Content-Type': 'text/plain; charset=utf-8',
      ...PRIVACY_HEADERS,
    });
    res.end('Требуется пароль команды КГТУ');
    return;
  }

  const filePath = resolveStaticPath(req.url);
  if (!filePath) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...PRIVACY_HEADERS });
    res.end('Not found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' ? 'no-store, no-cache, must-revalidate' : 'public, max-age=3600',
    ...PRIVACY_HEADERS,
  });
  fs.createReadStream(filePath).pipe(res);
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const reqPath = (req.url || '/').split('?')[0];
  if (reqPath !== '/ws' && reqPath !== '/') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  if (!isAuthorized(req)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm="KSTU BattleBots Private"\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

/** @type {Map<string, { code: string; matchFormat: string; clients: Map<string, { ws: WebSocket; robotId: string; ready: boolean }> }>} */
const rooms = new Map();

function makeCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return rooms.has(out) ? makeCode() : out;
}

function send(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function getPlayersRoster(room) {
  const players = [];
  for (const slot of ALL_SLOTS) {
    const entry = room.clients.get(slot);
    if (entry) {
      players.push({ slot, robotId: entry.robotId, ready: Boolean(entry.ready) });
    }
  }
  return players;
}

function broadcast(room, payload, excludeSlot = null) {
  const raw = JSON.stringify(payload);
  for (const [slot, entry] of room.clients.entries()) {
    if (slot === excludeSlot) continue;
    if (entry.ws && entry.ws.readyState === WebSocket.OPEN) {
      entry.ws.send(raw);
    }
  }
}

const heartbeatTimer = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);
heartbeatTimer.unref();

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  let currentCode = null;
  let currentSlot = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'create_room') {
      if (msg.protocol !== PROTOCOL_VERSION) {
        send(ws, { type: 'error', message: 'Вышло обновление игры! Нажмите Ctrl+F5, чтобы обновить страницу.' });
        return;
      }
      const code = makeCode();
      currentCode = code;
      currentSlot = 'red';
      const clients = new Map();
      clients.set('red', { ws, robotId: msg.robotId || 'bars_v', ready: true });
      const room = { code, matchFormat: 'ffa', clients };
      rooms.set(code, room);
      send(ws, {
        type: 'room_created',
        code,
        slot: 'red',
        players: getPlayersRoster(room),
        matchFormat: room.matchFormat,
      });
      return;
    }

    if (msg.type === 'join_room') {
      if (msg.protocol !== PROTOCOL_VERSION) {
        send(ws, { type: 'error', message: 'Вышло обновление игры! Нажмите Ctrl+F5, чтобы обновить страницу.' });
        return;
      }
      const code = String(msg.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        send(ws, { type: 'error', message: `Комната ${code} не найдена` });
        return;
      }
      const freeSlot = ALL_SLOTS.find((s) => s !== 'red' && !room.clients.has(s));
      if (!freeSlot) {
        send(ws, { type: 'error', message: `Комната ${code} заполнена (максимум 6 игроков).` });
        return;
      }
      currentCode = code;
      currentSlot = freeSlot;
      room.clients.set(freeSlot, { ws, robotId: msg.robotId || 'tulpar_h', ready: false });
      const players = getPlayersRoster(room);
      send(ws, {
        type: 'room_joined',
        code,
        slot: freeSlot,
        players,
        matchFormat: room.matchFormat,
      });
      broadcast(room, { type: 'room_players', players, matchFormat: room.matchFormat }, freeSlot);
      return;
    }

    const room = currentCode ? rooms.get(currentCode) : null;
    if (!room || !currentSlot) return;

    if (msg.type === 'select_robot') {
      const entry = room.clients.get(currentSlot);
      if (entry) {
        entry.robotId = msg.robotId;
        if (currentSlot !== 'red') {
          entry.ready = false;
        }
        broadcast(room, { type: 'room_players', players: getPlayersRoster(room), matchFormat: room.matchFormat });
      }
      return;
    }

    if (msg.type === 'set_ready') {
      const entry = room.clients.get(currentSlot);
      if (entry && currentSlot !== 'red') {
        entry.ready = Boolean(msg.ready);
        broadcast(room, { type: 'room_players', players: getPlayersRoster(room), matchFormat: room.matchFormat });
      }
      return;
    }

    if (msg.type === 'set_format' && currentSlot === 'red') {
      if (VALID_FORMATS.has(msg.matchFormat)) {
        room.matchFormat = msg.matchFormat;
        broadcast(room, { type: 'room_players', players: getPlayersRoster(room), matchFormat: room.matchFormat });
      }
      return;
    }

    if (msg.type === 'start_match' && currentSlot === 'red') {
      if (room.clients.size < 2) {
        send(ws, { type: 'error', message: 'Нужно минимум 2 игрока для старта матча.' });
        return;
      }
      for (const [slot, entry] of room.clients.entries()) {
        if (slot !== 'red' && !entry.ready) {
          send(ws, { type: 'error', message: 'Не все участники нажали «Готово»!' });
          return;
        }
      }
      const nextFormat = VALID_FORMATS.has(msg.matchFormat) ? msg.matchFormat : room.matchFormat;
      room.matchFormat = nextFormat;
      if (nextFormat === 'team_2v2' || nextFormat === 'team_3v3') {
        let countA = 0;
        let countB = 0;
        for (const slot of room.clients.keys()) {
          if (getSlotTeam(slot) === 'A') countA++;
          else countB++;
        }
        if (countA < 1 || countB < 1) {
          send(ws, { type: 'error', message: 'Для командного боя нужны игроки в обеих командах (А и Б).' });
          return;
        }
      }

      const rosterSnapshot = getPlayersRoster(room);
      broadcast(
        room,
        { ...msg, roster: rosterSnapshot, matchFormat: room.matchFormat },
        'red',
      );
      for (const [slot, entry] of room.clients.entries()) {
        if (slot !== 'red') {
          entry.ready = false;
        }
      }
      broadcast(room, { type: 'room_players', players: getPlayersRoster(room), matchFormat: room.matchFormat });
      return;
    }

    if (msg.type === 'rematch' && currentSlot === 'red') {
      broadcast(room, msg, 'red');
      return;
    }

    if (msg.type === 'tap_out' && currentSlot !== 'red') {
      const host = room.clients.get('red');
      if (host) {
        send(host.ws, { type: 'tap_out', slot: currentSlot });
      }
      return;
    }

    if (msg.type === 'input' && currentSlot !== 'red') {
      const host = room.clients.get('red');
      if (host) {
        send(host.ws, { type: 'input', slot: currentSlot, input: msg.input });
      }
      return;
    }

    if (msg.type === 'state' && currentSlot === 'red') {
      broadcast(room, msg, 'red');
    }
  });

  ws.on('close', () => {
    if (!currentCode || !currentSlot) return;
    const room = rooms.get(currentCode);
    if (!room) return;
    if (currentSlot === 'red') {
      broadcast(room, { type: 'peer_left', slot: 'red' }, 'red');
      rooms.delete(currentCode);
    } else {
      room.clients.delete(currentSlot);
      broadcast(room, { type: 'peer_left', slot: currentSlot });
      broadcast(room, { type: 'room_players', players: getPlayersRoster(room), matchFormat: room.matchFormat });
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const authMode = TEAM_PASSWORD ? `PROTECTED (user=${TEAM_USER})` : 'OPEN (no TEAM_PASSWORD set)';
  console.log(`[KSTU BattleBots Server] http://0.0.0.0:${PORT} (WS /ws) | Auth: ${authMode}`);
});
