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
  // SPA fallback only for extensionless routes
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
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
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

/** @type {Map<string, { code: string; host: WebSocket; guest: WebSocket | null; hostRobotId: string; guestRobotId: string }>} */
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

wss.on('connection', (ws) => {
  let currentCode = null;
  let role = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'create_room') {
      const code = makeCode();
      currentCode = code;
      role = 'host';
      rooms.set(code, {
        code,
        host: ws,
        guest: null,
        hostRobotId: msg.robotId || 'bars_v',
        guestRobotId: 'tulpar_h',
      });
      send(ws, { type: 'room_created', code, role: 'host' });
      return;
    }

    if (msg.type === 'join_room') {
      const code = String(msg.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        send(ws, { type: 'error', message: `Комната ${code} не найдена` });
        return;
      }
      if (room.guest) {
        send(ws, { type: 'error', message: `Комната ${code} уже заполнена` });
        return;
      }
      currentCode = code;
      role = 'guest';
      room.guest = ws;
      room.guestRobotId = msg.robotId || 'tulpar_h';
      send(ws, { type: 'room_joined', code, role: 'guest', hostRobotId: room.hostRobotId });
      send(room.host, { type: 'peer_joined', guestRobotId: room.guestRobotId });
      return;
    }

    const room = currentCode ? rooms.get(currentCode) : null;
    if (!room) return;

    if (msg.type === 'select_robot') {
      if (role === 'host') {
        room.hostRobotId = msg.robotId;
        send(room.guest, { type: 'peer_robot', robotId: msg.robotId });
      } else {
        room.guestRobotId = msg.robotId;
        send(room.host, { type: 'peer_robot', robotId: msg.robotId });
      }
      return;
    }

    if (msg.type === 'start_match' && role === 'host') {
      send(room.guest, msg);
      return;
    }

    if (msg.type === 'rematch' && role === 'host') {
      send(room.guest, msg);
      return;
    }

    if (msg.type === 'input' && role === 'guest') {
      send(room.host, msg);
      return;
    }

    if (msg.type === 'state' && role === 'host') {
      send(room.guest, msg);
    }
  });

  ws.on('close', () => {
    if (!currentCode) return;
    const room = rooms.get(currentCode);
    if (!room) return;
    if (role === 'host') {
      send(room.guest, { type: 'peer_left' });
      rooms.delete(currentCode);
    } else if (role === 'guest') {
      room.guest = null;
      send(room.host, { type: 'peer_left' });
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const authMode = TEAM_PASSWORD ? `PROTECTED (user=${TEAM_USER})` : 'OPEN (no TEAM_PASSWORD set)';
  console.log(`[KSTU BattleBots Server] http://0.0.0.0:${PORT} (WS /ws) | Auth: ${authMode}`);
});
