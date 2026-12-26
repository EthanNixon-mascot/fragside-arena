import { parentPort, workerData } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { TICK_MS } from '@fragside/shared';
import { Room } from './Room';
import type { MainToWorker, WorkerToMain } from './workerProtocol';

/**
 * Worker-thread entry: owns one Room and runs it at a fixed 128 Hz with drift-free scheduling.
 * The main thread only shuttles bytes between sockets and this worker.
 */
const port = parentPort!;
const { roomId, maxPlayers, maxQueuedCmds } = workerData as { roomId: string; maxPlayers: number; maxQueuedCmds: number };

const post = (m: WorkerToMain, transfer?: ArrayBuffer[]) => port.postMessage(m, transfer ?? []);

const room = new Room({
  roomId,
  maxPlayers,
  maxQueuedCmds,
  // Not transferred: a snapshot buffer is shared by every recipient in the room, and transferring
  // would detach it after the first send. Structured clone of a few hundred bytes is cheap.
  send: (sid, data) => post({ t: 'send', sid, data }),
  kick: (sid, reason) => post({ t: 'kick', sid, reason }),
  now: () => Date.now(),
});

port.on('message', (m: MainToWorker) => {
  switch (m.t) {
    case 'msg':
      room.onMessage(m.sid, m.data);
      break;
    case 'leave':
      room.removeSession(m.sid);
      break;
    case 'stop':
      process.exit(0);
  }
});

// ---- fixed-tick scheduler ----
const start = performance.now();
let ticks = 0;
const tickTimes: number[] = [];
let lastStats = start;

function loop(): void {
  const now = performance.now();
  let caughtUp = 0;
  while (now - start >= (ticks + 1) * TICK_MS && caughtUp < 16) {
    const t0 = performance.now();
    room.step();
    tickTimes.push(performance.now() - t0);
    ticks++;
    caughtUp++;
  }
  if (caughtUp === 16) {
    // Severely behind (e.g. host stall): drop the backlog instead of fast-forwarding the world.
    ticks = Math.floor((performance.now() - start) / TICK_MS);
  }

  if (now - lastStats >= 1000) {
    const sorted = tickTimes.slice().sort((a, b) => a - b);
    const avg = sorted.reduce((a, b) => a + b, 0) / Math.max(1, sorted.length);
    const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))] ?? 0;
    post({ t: 'stats', players: room.playerCount, tick: room.tick, tickRate: (tickTimes.length * 1000) / (now - lastStats), avgMs: avg, p99Ms: p99 });
    tickTimes.length = 0;
    lastStats = now;
  }

  const wait = start + (ticks + 1) * TICK_MS - performance.now();
  if (wait > 1.5) setTimeout(loop, wait - 1);
  else setImmediate(loop);
}
loop();
