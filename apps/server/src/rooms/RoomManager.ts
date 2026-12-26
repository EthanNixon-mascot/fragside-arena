import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import type { MainToWorker, RoomStats, WorkerToMain } from './workerProtocol';

export interface SessionSink {
  send(data: Uint8Array): void;
  close(reason: string): void;
}

interface RoomHandle {
  id: string;
  worker: Worker;
  sessions: Set<number>;
  stats: RoomStats;
  idleSince: number | null;
}

const IDLE_ROOM_TTL_MS = 60_000;

/**
 * Owns one worker thread per room and routes bytes between sockets and workers.
 * Dev (tsx) runs the .ts worker through the tsx loader; production runs the bundled .js.
 */
export class RoomManager {
  private readonly rooms = new Map<string, RoomHandle>();
  private readonly sessionRoom = new Map<number, RoomHandle>();
  private readonly sinks = new Map<number, SessionSink>();
  private readonly reaper: NodeJS.Timeout;

  constructor(private readonly opts: { maxPlayersPerRoom: number; maxQueuedCmds: number; maxRooms: number }) {
    this.reaper = setInterval(() => this.reapIdleRooms(), 10_000);
    this.reaper.unref();
  }

  /** Places a session in a room (creating it on demand). Returns false if the room cap is hit. */
  join(sid: number, roomId: string, sink: SessionSink): boolean {
    let room = this.rooms.get(roomId);
    if (!room) {
      if (this.rooms.size >= this.opts.maxRooms) return false;
      room = this.createRoom(roomId);
    }
    room.sessions.add(sid);
    room.idleSince = null;
    this.sessionRoom.set(sid, room);
    this.sinks.set(sid, sink);
    return true;
  }

  forward(sid: number, data: Uint8Array): void {
    const room = this.sessionRoom.get(sid);
    if (!room) return;
    const copy = data.slice();
    this.post(room, { t: 'msg', sid, data: copy }, [copy.buffer as ArrayBuffer]);
  }

  leave(sid: number): void {
    const room = this.sessionRoom.get(sid);
    this.sinks.delete(sid);
    if (!room) return;
    this.sessionRoom.delete(sid);
    room.sessions.delete(sid);
    this.post(room, { t: 'leave', sid });
    if (room.sessions.size === 0) room.idleSince = Date.now();
  }

  stats(): RoomStats[] {
    return [...this.rooms.values()].map((r) => r.stats);
  }

  async shutdown(): Promise<void> {
    clearInterval(this.reaper);
    await Promise.all([...this.rooms.values()].map((r) => r.worker.terminate()));
    this.rooms.clear();
  }

  private createRoom(id: string): RoomHandle {
    const isTs = import.meta.url.endsWith('.ts');
    const workerUrl = new URL(isTs ? './roomWorker.ts' : './roomWorker.js', import.meta.url);
    const worker = new Worker(fileURLToPath(workerUrl), {
      workerData: { roomId: id, maxPlayers: this.opts.maxPlayersPerRoom, maxQueuedCmds: this.opts.maxQueuedCmds },
      execArgv: isTs ? ['--import', 'tsx'] : [],
    });
    const handle: RoomHandle = {
      id,
      worker,
      sessions: new Set(),
      stats: { roomId: id, players: 0, tick: 0, tickRate: 0, avgMs: 0, p99Ms: 0 },
      idleSince: null,
    };
    worker.on('message', (m: WorkerToMain) => {
      switch (m.t) {
        case 'send':
          this.sinks.get(m.sid)?.send(m.data);
          break;
        case 'kick':
          this.sinks.get(m.sid)?.close(m.reason);
          break;
        case 'stats':
          handle.stats = { roomId: id, players: m.players, tick: m.tick, tickRate: m.tickRate, avgMs: m.avgMs, p99Ms: m.p99Ms };
          break;
      }
    });
    worker.on('error', (err) => {
      console.error(`[room ${id}] worker crashed`, err);
      for (const sid of handle.sessions) this.sinks.get(sid)?.close('room crashed');
      this.rooms.delete(id);
    });
    this.rooms.set(id, handle);
    console.log(`[rooms] created ${id}`);
    return handle;
  }

  private post(room: RoomHandle, m: MainToWorker, transfer: ArrayBuffer[] = []): void {
    room.worker.postMessage(m, transfer);
  }

  private reapIdleRooms(): void {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      if (room.idleSince !== null && now - room.idleSince > IDLE_ROOM_TTL_MS) {
        void room.worker.terminate();
        this.rooms.delete(room.id);
        console.log(`[rooms] reaped idle ${room.id}`);
      }
    }
  }
}
