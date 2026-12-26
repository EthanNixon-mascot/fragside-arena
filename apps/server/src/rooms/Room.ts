import {
  buildGrayboxMap,
  ByteWriter,
  CollisionWorld,
  createMoveState,
  decode,
  encode,
  MsgType,
  playerMove,
  PROTOCOL_VERSION,
  TICK_DT,
  TICK_RATE,
  WEAPONS,
  type MapData,
  type PlayerMoveState,
  type SnapshotPlayer,
  type UserCmd,
} from '@fragside/shared';

export interface RoomPlayer {
  id: number;
  sid: number;
  name: string;
  move: PlayerMoveState;
  queue: UserCmd[];
  lastQueuedTick: number;
  lastCmd: UserCmd;
  lastProcessedTick: number;
  hp: number;
}

export interface RoomOptions {
  roomId: string;
  maxPlayers: number;
  maxQueuedCmds: number;
  send: (sid: number, data: Uint8Array) => void;
  kick?: (sid: number, reason: string) => void;
  now?: () => number;
}

const ERR_PROTOCOL = 1;
const ERR_ROOM_FULL = 2;

/**
 * Authoritative simulation for one room. Pure (no sockets/threads) so it can be unit-tested and
 * also run inside a browser Web Worker for vs-Bot / Training (Phase 1/3).
 */
export class Room {
  readonly map: MapData;
  readonly world: CollisionWorld;
  readonly players = new Map<number, RoomPlayer>();
  private readonly bySid = new Map<number, RoomPlayer>();
  private nextPlayerId = 1;
  private spawnCursor = 0;
  tick = 0;
  private readonly writer = new ByteWriter(2048);

  constructor(private readonly opts: RoomOptions) {
    this.map = buildGrayboxMap();
    this.world = new CollisionWorld(this.map);
  }

  get playerCount(): number {
    return this.players.size;
  }

  /** Handles one binary message from a session. */
  onMessage(sid: number, data: Uint8Array): void {
    let msg;
    try {
      msg = decode(data);
    } catch {
      this.opts.kick?.(sid, 'malformed packet');
      return;
    }
    const player = this.bySid.get(sid);
    switch (msg.type) {
      case MsgType.Hello: {
        if (player) return;
        if (msg.protocol !== PROTOCOL_VERSION) {
          this.sendTo(sid, { type: MsgType.Error, code: ERR_PROTOCOL, message: `protocol mismatch (server ${PROTOCOL_VERSION})` });
          this.opts.kick?.(sid, 'protocol mismatch');
          return;
        }
        if (this.players.size >= this.opts.maxPlayers) {
          this.sendTo(sid, { type: MsgType.Error, code: ERR_ROOM_FULL, message: 'room full' });
          this.opts.kick?.(sid, 'room full');
          return;
        }
        this.addPlayer(sid, sanitizeName(msg.name));
        return;
      }
      case MsgType.Input: {
        if (!player) return;
        for (const c of msg.cmds) {
          if (c.tick <= player.lastQueuedTick) continue; // redundant copy
          if (!Number.isFinite(c.yaw) || !Number.isFinite(c.pitch)) continue;
          c.pitch = Math.max(-1.55, Math.min(1.55, c.pitch));
          player.queue.push(c);
          player.lastQueuedTick = c.tick;
        }
        // Never let a client bank commands (speed-hack / burst protection)
        while (player.queue.length > this.opts.maxQueuedCmds) player.queue.shift();
        return;
      }
      case MsgType.Ping: {
        this.sendTo(sid, { type: MsgType.Pong, clientTime: msg.clientTime, serverTime: this.opts.now?.() ?? Date.now(), serverTick: this.tick });
        return;
      }
      default:
        return;
    }
  }

  addPlayer(sid: number, name: string): RoomPlayer {
    const spawn = this.map.spawns[this.spawnCursor++ % this.map.spawns.length];
    const id = this.nextPlayerId++;
    const p: RoomPlayer = {
      id,
      sid,
      name,
      move: createMoveState(spawn.x, spawn.y, spawn.z, spawn.yaw),
      queue: [],
      lastQueuedTick: -1,
      lastCmd: { tick: 0, buttons: 0, yaw: spawn.yaw, pitch: 0, weaponSlot: 0 },
      lastProcessedTick: 0,
      hp: 100,
    };
    this.players.set(id, p);
    this.bySid.set(sid, p);
    this.sendTo(sid, { type: MsgType.Welcome, playerId: id, tickRate: TICK_RATE, serverTick: this.tick, mapId: this.map.id, roomId: this.opts.roomId });
    return p;
  }

  removeSession(sid: number): void {
    const p = this.bySid.get(sid);
    if (!p) return;
    this.bySid.delete(sid);
    this.players.delete(p.id);
  }

  /** Advances the simulation one tick and broadcasts a snapshot. */
  step(): void {
    this.tick++;
    for (const p of this.players.values()) {
      const cmd = p.queue.shift();
      let use: UserCmd;
      if (cmd) {
        use = cmd;
        p.lastCmd = cmd;
        p.lastProcessedTick = cmd.tick;
      } else {
        // Packet loss / late input: repeat the last command. A held jump stays "held", so a
        // repeated command can never trigger an extra jump.
        use = p.lastCmd;
      }
      playerMove(p.move, use, this.world, TICK_DT, { maxSpeedUnits: WEAPONS.ak47.moveSpeedUnits });
      if (p.move.y < this.map.bounds.min[1] - 4) this.respawn(p);
    }
    this.broadcastSnapshot();
  }

  private respawn(p: RoomPlayer): void {
    const s = this.map.spawns[(p.id - 1) % this.map.spawns.length];
    p.move = createMoveState(s.x, s.y, s.z, s.yaw);
  }

  private broadcastSnapshot(): void {
    if (this.players.size === 0) return;
    const players: SnapshotPlayer[] = [];
    for (const p of this.players.values()) {
      const m = p.move;
      players.push({
        id: p.id, x: m.x, y: m.y, z: m.z, vx: m.vx, vy: m.vy, vz: m.vz, yaw: m.yaw, pitch: m.pitch,
        flags: (m.grounded ? 1 : 0) | (m.ducked ? 2 : 0), duck: Math.round(m.duckAmount * 255), hp: p.hp,
        lastCmdTick: p.lastProcessedTick,
      });
    }
    const bytes = encode({ type: MsgType.Snapshot, tick: this.tick, players }, this.writer);
    for (const p of this.players.values()) this.opts.send(p.sid, bytes);
  }

  private sendTo(sid: number, msg: Parameters<typeof encode>[0]): void {
    this.opts.send(sid, encode(msg, this.writer));
  }
}

function sanitizeName(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 24);
  return clean || 'Player';
}
