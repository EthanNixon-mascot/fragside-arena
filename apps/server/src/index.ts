import http from 'node:http';
import { WebSocketServer, type WebSocket, type RawData } from 'ws';
import { decode, MsgType } from '@fragside/shared';
import { config } from './config';
import { Queue1v1 } from './matchmaking/Queue1v1';
import { RoomManager } from './rooms/RoomManager';
import { createStaticHandler } from './static';

const startedAt = Date.now();
const rooms = new RoomManager({ maxPlayersPerRoom: config.maxPlayersPerRoom, maxQueuedCmds: config.maxQueuedCmds, maxRooms: config.maxRooms });
const queue1v1 = new Queue1v1();
const serveStatic = createStaticHandler(config.staticDir);

const server = http.createServer((req, res) => {
  const url = req.url ?? '/';
  if (url === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('ok');
    return;
  }
  if (url === '/api/status') {
    const body = JSON.stringify({
      build: config.build,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      sessions: sessions.size,
      queue1v1: queue1v1.size,
      rooms: rooms.stats(),
    });
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(body);
    return;
  }
  serveStatic(req, res).catch((err) => {
    console.error('[http] static error', err);
    if (!res.headersSent) res.writeHead(500).end();
    else res.destroy();
  });
});

// ---- WebSocket transport (/ws game rooms & /ws/queue 1v1 matchmaking) ----
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 16 * 1024 });
const sessions = new Map<number, WebSocket>();
let nextSid = 1;
let nextQid = 1;
const ROOM_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

server.on('upgrade', (req, socket, head) => {
  const parsed = new URL(req.url ?? '/', 'http://x');
  if (parsed.pathname === '/ws') {
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
    return;
  }
  if (parsed.pathname === '/ws/queue') {
    const qName = parsed.searchParams.get('name') ?? 'Player';
    wss.handleUpgrade(req, socket, head, (ws) => onQueueConnection(ws, qName));
    return;
  }
  socket.destroy();
});

function onQueueConnection(ws: WebSocket, name: string): void {
  const qid = nextQid++;
  queue1v1.enqueue(qid, name, {
    sendJson: (payload) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
    },
    close: (code = 1000, reason = '') => {
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
        ws.close(code, reason);
      }
    },
  });
  ws.on('message', (raw, isBinary) => {
    if (isBinary) return;
    try {
      const msg = JSON.parse(raw.toString('utf8')) as { type?: string };
      if (msg.type === 'ping' && ws.readyState === ws.OPEN) {
        ws.send('{"type":"pong"}');
      }
    } catch {
      // ignore malformed keepalive
    }
  });
  ws.on('close', () => queue1v1.leave(qid));
  ws.on('error', () => {
    queue1v1.leave(qid);
    ws.terminate();
  });
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function onConnection(ws: WebSocket): void {
  const sid = nextSid++;
  sessions.set(sid, ws);
  let joined = false;
  ws.binaryType = 'nodebuffer';

  // A client that never says Hello is dropped.
  const helloTimer = setTimeout(() => {
    if (!joined) ws.close(4000, 'hello timeout');
  }, 5000);

  ws.on('message', (raw, isBinary) => {
    if (!isBinary) {
      ws.close(4001, 'binary only');
      return;
    }
    const bytes = toBytes(raw);
    if (!joined) {
      let msg;
      try {
        msg = decode(bytes);
      } catch {
        ws.close(4002, 'malformed');
        return;
      }
      if (msg.type !== MsgType.Hello) {
        ws.close(4003, 'expected hello');
        return;
      }
      const roomId = msg.room.toLowerCase();
      if (!ROOM_ID.test(roomId)) {
        ws.close(4004, 'bad room id');
        return;
      }
      const ok = rooms.join(sid, roomId, {
        send: (data) => {
          if (ws.readyState === ws.OPEN) ws.send(data, { binary: true });
        },
        close: (reason) => ws.close(4010, reason.slice(0, 120)),
      });
      if (!ok) {
        ws.close(4005, 'server full');
        return;
      }
      joined = true;
      clearTimeout(helloTimer);
    }
    rooms.forward(sid, bytes);
  });

  ws.on('close', () => {
    clearTimeout(helloTimer);
    sessions.delete(sid);
    rooms.leave(sid);
  });
  ws.on('error', () => ws.terminate());
}

server.listen(config.port, config.host, () => {
  console.log(`[fragside-arena] build ${config.build} listening on http://${config.host}:${config.port} (static: ${config.staticDir})`);
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[fragside-arena] ${signal}: shutting down`);
  for (const ws of sessions.values()) ws.close(1012, 'server restarting');
  server.close();
  await rooms.shutdown();
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
