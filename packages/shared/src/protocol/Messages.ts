import { PROTOCOL_VERSION } from '../constants';
import type { UserCmd } from '../movement/PlayerMove';
import { ByteReader, ByteWriter } from './ByteBuffer';

/**
 * Wire protocol v1 (binary, little-endian). Phase 0 skeleton: handshake, input, snapshot, ping.
 * Phase 4 adds delta-compressed snapshots, events (shots, hits, round state) and lag-comp acks.
 */
export enum MsgType {
  // client → server
  Hello = 1,
  Input = 2,
  Ping = 3,
  // server → client
  Welcome = 64,
  Snapshot = 65,
  Pong = 66,
  Error = 67,
}

export interface HelloMsg { type: MsgType.Hello; protocol: number; name: string; room: string }
export interface InputMsg { type: MsgType.Input; ackTick: number; cmds: UserCmd[] }
export interface PingMsg { type: MsgType.Ping; clientTime: number }
export interface WelcomeMsg { type: MsgType.Welcome; playerId: number; tickRate: number; serverTick: number; mapId: string; roomId: string }
export interface SnapshotPlayer {
  id: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number;
  /** bit0 grounded, bit1 ducked */
  flags: number;
  duck: number; // 0..255 → duckAmount
  hp: number;
  /** Last user command tick the server processed for this player (for reconciliation). */
  lastCmdTick: number;
}
export interface SnapshotMsg { type: MsgType.Snapshot; tick: number; players: SnapshotPlayer[] }
export interface PongMsg { type: MsgType.Pong; clientTime: number; serverTime: number; serverTick: number }
export interface ErrorMsg { type: MsgType.Error; code: number; message: string }

export type ClientMsg = HelloMsg | InputMsg | PingMsg;
export type ServerMsg = WelcomeMsg | SnapshotMsg | PongMsg | ErrorMsg;
export type AnyMsg = ClientMsg | ServerMsg;

export function encode(msg: AnyMsg, w: ByteWriter = new ByteWriter(256)): Uint8Array {
  w.reset().u8w(msg.type);
  switch (msg.type) {
    case MsgType.Hello:
      w.u16(msg.protocol).str(msg.name).str(msg.room);
      break;
    case MsgType.Input:
      w.u32(msg.ackTick).u8w(msg.cmds.length);
      for (const c of msg.cmds) w.u32(c.tick).u16(c.buttons).f32(c.yaw).f32(c.pitch).u8w(c.weaponSlot);
      break;
    case MsgType.Ping:
      w.f64(msg.clientTime);
      break;
    case MsgType.Welcome:
      w.u16(msg.playerId).u16(msg.tickRate).u32(msg.serverTick).str(msg.mapId).str(msg.roomId);
      break;
    case MsgType.Snapshot:
      w.u32(msg.tick).u8w(msg.players.length);
      for (const p of msg.players) {
        w.u16(p.id).f32(p.x).f32(p.y).f32(p.z).f32(p.vx).f32(p.vy).f32(p.vz)
          .f32(p.yaw).angle16(p.pitch).u8w(p.flags).u8w(p.duck).u8w(p.hp).u32(p.lastCmdTick);
      }
      break;
    case MsgType.Pong:
      w.f64(msg.clientTime).f64(msg.serverTime).u32(msg.serverTick);
      break;
    case MsgType.Error:
      w.u16(msg.code).str(msg.message);
      break;
  }
  return w.finish();
}

export function decode(data: Uint8Array): AnyMsg {
  const r = new ByteReader(data);
  const type = r.u8r() as MsgType;
  switch (type) {
    case MsgType.Hello:
      return { type, protocol: r.u16(), name: r.str(), room: r.str() };
    case MsgType.Input: {
      const ackTick = r.u32();
      const n = r.u8r();
      const cmds: UserCmd[] = [];
      for (let i = 0; i < n; i++) cmds.push({ tick: r.u32(), buttons: r.u16(), yaw: r.f32(), pitch: r.f32(), weaponSlot: r.u8r() });
      return { type, ackTick, cmds };
    }
    case MsgType.Ping:
      return { type, clientTime: r.f64() };
    case MsgType.Welcome:
      return { type, playerId: r.u16(), tickRate: r.u16(), serverTick: r.u32(), mapId: r.str(), roomId: r.str() };
    case MsgType.Snapshot: {
      const tick = r.u32();
      const n = r.u8r();
      const players: SnapshotPlayer[] = [];
      for (let i = 0; i < n; i++) {
        players.push({
          id: r.u16(), x: r.f32(), y: r.f32(), z: r.f32(), vx: r.f32(), vy: r.f32(), vz: r.f32(),
          yaw: r.f32(), pitch: r.angle16(), flags: r.u8r(), duck: r.u8r(), hp: r.u8r(), lastCmdTick: r.u32(),
        });
      }
      return { type, tick, players };
    }
    case MsgType.Pong:
      return { type, clientTime: r.f64(), serverTime: r.f64(), serverTick: r.u32() };
    case MsgType.Error:
      return { type, code: r.u16(), message: r.str() };
    default:
      throw new Error(`unknown message type ${type}`);
  }
}

export const helloFor = (name: string, room = 'sandbox'): HelloMsg => ({ type: MsgType.Hello, protocol: PROTOCOL_VERSION, name, room });
