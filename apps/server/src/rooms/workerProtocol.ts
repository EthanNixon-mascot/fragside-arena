export type MainToWorker =
  | { t: 'msg'; sid: number; data: Uint8Array }
  | { t: 'leave'; sid: number }
  | { t: 'stop' };

export type WorkerToMain =
  | { t: 'send'; sid: number; data: Uint8Array }
  | { t: 'kick'; sid: number; reason: string }
  | { t: 'stats'; players: number; tick: number; tickRate: number; avgMs: number; p99Ms: number };

export interface RoomStats {
  roomId: string;
  players: number;
  tick: number;
  tickRate: number;
  avgMs: number;
  p99Ms: number;
}
