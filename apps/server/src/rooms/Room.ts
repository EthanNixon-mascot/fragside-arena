import {
  buildGrayboxMap,
  ByteWriter,
  CollisionWorld,
  decode,
  encode,
  INTERP_TICKS,
  MatchSim,
  MsgType,
  PROTOCOL_VERSION,
  TICK_RATE,
  type MapData,
  type SimPlayer,
  type SnapshotPlayer,
  type TeamIndex,
  type UserCmd,
} from '@fragside/shared';

export interface SessionState {
  sid: number;
  playerId: number;
  queue: UserCmd[];
  lastQueuedTick: number;
}

export interface RoomOptions {
  roomId: string;
  maxPlayers: number;
  maxQueuedCmds: number;
  /** When true (default), keeps a server-side bot opponent while a single human is in the room. */
  botFill?: boolean;
  send: (sid: number, data: Uint8Array) => void;
  kick?: (sid: number, reason: string) => void;
  now?: () => number;
}

const ERR_PROTOCOL = 1;
const ERR_ROOM_FULL = 2;

/**
 * Authoritative 128-tick game room backed by `MatchSim`.
 * Runs inside a worker thread on the server; handles handshake, input queues, weapon picks,
 * server-side bot fill when 1 player is waiting for an opponent, and snapshot/event broadcasts.
 */
export class Room {
  readonly map: MapData;
  readonly world: CollisionWorld;
  readonly sim: MatchSim;
  private readonly sessions = new Map<number, SessionState>();
  private fillBotId: number | null = null;
  private readonly writer = new ByteWriter(4096);
  private readonly stepCmds = new Map<number, UserCmd>();

  constructor(private readonly opts: RoomOptions) {
    this.map = buildGrayboxMap();
    this.world = new CollisionWorld(this.map);
    this.sim = new MatchSim({ mode: 'duel', map: this.map, world: this.world });
  }

  /** Number of connected human players in this room. */
  get playerCount(): number {
    return this.sessions.size;
  }

  get tick(): number {
    return this.sim.tick;
  }

  get players(): Map<number, SimPlayer> {
    return this.sim.players;
  }

  sessionOf(sid: number): SessionState | undefined {
    return this.sessions.get(sid);
  }

  onMessage(sid: number, data: Uint8Array): void {
    let msg;
    try {
      msg = decode(data);
    } catch {
      this.opts.kick?.(sid, 'malformed packet');
      return;
    }
    const sess = this.sessions.get(sid);
    switch (msg.type) {
      case MsgType.Hello: {
        if (sess) return;
        if (msg.protocol !== PROTOCOL_VERSION) {
          this.sendTo(sid, { type: MsgType.Error, code: ERR_PROTOCOL, message: `protocol mismatch (server ${PROTOCOL_VERSION})` });
          this.opts.kick?.(sid, 'protocol mismatch');
          return;
        }
        if (this.sessions.size >= this.opts.maxPlayers) {
          this.sendTo(sid, { type: MsgType.Error, code: ERR_ROOM_FULL, message: 'room full' });
          this.opts.kick?.(sid, 'room full');
          return;
        }
        this.addHumanSession(sid, sanitizeName(msg.name));
        return;
      }
      case MsgType.Input: {
        if (!sess) return;
        const newestCmdTick = msg.cmds.length > 0 ? msg.cmds[msg.cmds.length - 1].tick : 0;
        for (const c of msg.cmds) {
          if (c.tick <= sess.lastQueuedTick) continue;
          if (!Number.isFinite(c.yaw) || !Number.isFinite(c.pitch)) continue;
          c.pitch = Math.max(-1.55, Math.min(1.55, c.pitch));
          if (msg.ackTick > 0) {
            const cmdAge = Math.max(0, newestCmdTick - c.tick);
            c.viewTick = Math.max(1, msg.ackTick - INTERP_TICKS - cmdAge);
          }
          sess.queue.push(c);
          sess.lastQueuedTick = c.tick;
        }
        while (sess.queue.length > this.opts.maxQueuedCmds) sess.queue.shift();
        return;
      }
      case MsgType.WeaponPick: {
        if (!sess) return;
        this.sim.pickWeapon(sess.playerId, msg.weaponId);
        return;
      }
      case MsgType.Ping: {
        this.sendTo(sid, {
          type: MsgType.Pong,
          clientTime: msg.clientTime,
          serverTime: this.opts.now?.() ?? Date.now(),
          serverTick: this.sim.tick,
        });
        return;
      }
      default:
        return;
    }
  }

  private addHumanSession(sid: number, name: string): SimPlayer {
    // Balance teams among humans
    let h0 = 0;
    let h1 = 0;
    for (const s of this.sessions.values()) {
      const sp = this.sim.players.get(s.playerId);
      if (sp?.team === 0) h0++;
      else if (sp?.team === 1) h1++;
    }
    const team: TeamIndex = h0 <= h1 ? 0 : 1;

    // Remove fill bot before adding the second human so they get a clean human-vs-human match
    const hadFillBot = this.fillBotId !== null && this.sessions.size >= 1;
    if (hadFillBot && this.fillBotId !== null) {
      this.sim.removePlayer(this.fillBotId);
      this.fillBotId = null;
    }

    const p = this.sim.addPlayer({ name, team, isBot: false });
    this.sessions.set(sid, { sid, playerId: p.id, queue: [], lastQueuedTick: -1 });
    this.sendTo(sid, {
      type: MsgType.Welcome,
      playerId: p.id,
      tickRate: TICK_RATE,
      serverTick: this.sim.tick,
      mapId: this.map.id,
      roomId: this.opts.roomId,
    });

    this.syncBotFill();
    if (hadFillBot || this.sessions.size === 2) {
      this.sim.restartMatch();
    }
    return p;
  }

  removeSession(sid: number): void {
    const sess = this.sessions.get(sid);
    if (!sess) return;
    const leaver = this.sim.players.get(sess.playerId);
    this.sessions.delete(sid);
    this.sim.removePlayer(sess.playerId);
    const allowFill = this.opts.botFill !== false && !this.opts.roomId.endsWith('-nobot');
    if (!allowFill && this.sessions.size === 1) {
      const sole = [...this.sessions.values()][0];
      const rem = this.sim.players.get(sole.playerId);
      const evBytes = encode(
        {
          type: MsgType.Events,
          events: [
            {
              type: 'banner',
              tick: this.sim.tick,
              title: 'OPPONENT DISCONNECTED',
              subtitle: `${leaver?.name ?? 'Opponent'} left · Victory by forfeit (ESC to re-queue)`,
              winnerTeam: rem?.team ?? null,
            },
          ],
        },
        this.writer,
      );
      this.opts.send(sole.sid, evBytes);
    }
    this.syncBotFill();
  }

  private syncBotFill(): void {
    const allowFill = this.opts.botFill !== false && !this.opts.roomId.endsWith('-nobot');
    if (!allowFill || this.sessions.size !== 1) {
      if (this.fillBotId !== null) {
        this.sim.removePlayer(this.fillBotId);
        this.fillBotId = null;
      }
      return;
    }
    if (this.fillBotId === null) {
      const sole = [...this.sessions.values()][0];
      const human = this.sim.players.get(sole.playerId);
      const botTeam: TeamIndex = human?.team === 0 ? 1 : 0;
      const bot = this.sim.addPlayer({
        name: '[BOT] Kestrel',
        team: botTeam,
        isBot: true,
        difficulty: 'challenging',
      });
      this.fillBotId = bot.id;
      this.sim.restartMatch();
    }
  }

  /** Advances the simulation one tick and broadcasts snapshots + events. */
  step(): void {
    if (this.sessions.size === 0) {
      this.sim.tick++;
      return;
    }
    this.stepCmds.clear();
    for (const sess of this.sessions.values()) {
      const cmd = sess.queue.shift();
      if (cmd) this.stepCmds.set(sess.playerId, cmd);
    }
    const events = this.sim.step(this.stepCmds);
    if (events.length > 0) {
      const evBytes = encode({ type: MsgType.Events, events }, this.writer);
      for (const sess of this.sessions.values()) this.opts.send(sess.sid, evBytes);
    }
    this.broadcastSnapshot();
  }

  private broadcastSnapshot(): void {
    if (this.sessions.size === 0) return;
    const players: SnapshotPlayer[] = [];
    for (const p of this.sim.players.values()) {
      const m = p.move;
      const rt = this.sim.activeRuntime(p);
      const flags =
        (m.grounded ? 1 : 0) |
        (m.ducked ? 2 : 0) |
        (p.alive ? 4 : 0) |
        (p.isBot ? 8 : 0) |
        (rt.reloadEnd > 0 ? 16 : 0);
      players.push({
        id: p.id,
        name: p.name,
        team: p.team,
        x: m.x, y: m.y, z: m.z,
        vx: m.vx, vy: m.vy, vz: m.vz,
        yaw: m.yaw, pitch: m.pitch,
        flags,
        duck: Math.round(m.duckAmount * 255),
        stamina: Math.round(Math.min(240, m.stamina * 3)),
        hp: p.hp,
        weaponId: this.sim.activeWeaponId(p),
        activeSlot: p.activeSlot,
        primaryId: p.slots[1],
        secondaryId: p.slots[2],
        ammo: rt.ammo,
        reserve: rt.reserve,
        scopeLevel: rt.scopeLevel,
        sprayIndex: rt.sprayIndex,
        kills: p.kills,
        deaths: p.deaths,
        lastCmdTick: p.lastProcessedTick,
      });
    }
    const bytes = encode(
      {
        type: MsgType.Snapshot,
        tick: this.sim.tick,
        match: {
          phase: this.sim.phase,
          round: this.sim.score.round,
          overtime: this.sim.score.overtime,
          score: [this.sim.score.score[0], this.sim.score.score[1]],
          team0Side: this.sim.score.team0Side,
          timeLeftSec: this.sim.phaseRemainingSec,
        },
        players,
      },
      this.writer,
    );
    for (const sess of this.sessions.values()) this.opts.send(sess.sid, bytes);
  }

  private sendTo(sid: number, msg: Parameters<typeof encode>[0]): void {
    this.opts.send(sid, encode(msg, this.writer));
  }
}

function sanitizeName(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 24);
  return clean || 'Player';
}
