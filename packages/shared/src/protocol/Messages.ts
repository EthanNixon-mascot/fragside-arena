import { PROTOCOL_VERSION } from '../constants';
import { HitGroup } from '../hitboxes/Hitboxes';
import { MaterialId } from '../materials';
import type { TeamIndex } from '../match/MatchRules';
import type { UserCmd } from '../movement/PlayerMove';
import type { RoundPhase, SimEvent } from '../sim/MatchSim';
import { indexToWeapon, weaponToIndex, type WeaponId } from '../weapons/WeaponDefs';
import { ByteReader, ByteWriter } from './ByteBuffer';

/**
 * Wire protocol v2 (binary, little-endian).
 * Carries handshake, 3× redundant user commands, weapon pick requests, 128-tick match/player
 * snapshots (including stamina, weapon/ammo/scope/reload, scores, round timer), and combat events.
 */
export enum MsgType {
  // client → server
  Hello = 1,
  Input = 2,
  Ping = 3,
  WeaponPick = 4,
  // server → client
  Welcome = 64,
  Snapshot = 65,
  Pong = 66,
  Error = 67,
  Events = 68,
}

const PHASES: RoundPhase[] = ['freeze', 'live', 'round_end', 'match_over'];

export interface HelloMsg { type: MsgType.Hello; protocol: number; name: string; room: string }
export interface InputMsg { type: MsgType.Input; ackTick: number; cmds: UserCmd[] }
export interface PingMsg { type: MsgType.Ping; clientTime: number }
export interface WeaponPickMsg { type: MsgType.WeaponPick; weaponId: WeaponId }
export interface WelcomeMsg { type: MsgType.Welcome; playerId: number; tickRate: number; serverTick: number; mapId: string; roomId: string }

export interface SnapshotPlayer {
  id: number;
  name: string;
  team: TeamIndex;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number;
  /** bit0 grounded, bit1 ducked, bit2 alive, bit3 isBot, bit4 reloading */
  flags: number;
  duck: number; // 0..255 → duckAmount
  stamina: number; // 0..240 → stamina * 3
  hp: number;
  weaponId: WeaponId;
  activeSlot: 1 | 2 | 3;
  primaryId: WeaponId;
  secondaryId: WeaponId;
  ammo: number;
  reserve: number;
  scopeLevel: number;
  sprayIndex: number; // 0..30 float
  kills: number;
  deaths: number;
  /** Last user command tick the server processed for this player (for reconciliation). */
  lastCmdTick: number;
}

export interface SnapshotMatch {
  phase: RoundPhase;
  round: number;
  overtime: number;
  score: [number, number];
  team0Side: 0 | 1;
  timeLeftSec: number;
}

export interface SnapshotMsg {
  type: MsgType.Snapshot;
  tick: number;
  match: SnapshotMatch;
  players: SnapshotPlayer[];
}

export interface EventsMsg { type: MsgType.Events; events: SimEvent[] }
export interface PongMsg { type: MsgType.Pong; clientTime: number; serverTime: number; serverTick: number }
export interface ErrorMsg { type: MsgType.Error; code: number; message: string }

export type ClientMsg = HelloMsg | InputMsg | PingMsg | WeaponPickMsg;
export type ServerMsg = WelcomeMsg | SnapshotMsg | PongMsg | ErrorMsg | EventsMsg;
export type AnyMsg = ClientMsg | ServerMsg;

export function encode(msg: AnyMsg, w: ByteWriter = new ByteWriter(512)): Uint8Array {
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
    case MsgType.WeaponPick:
      w.u8w(weaponToIndex(msg.weaponId));
      break;
    case MsgType.Welcome:
      w.u16(msg.playerId).u16(msg.tickRate).u32(msg.serverTick).str(msg.mapId).str(msg.roomId);
      break;
    case MsgType.Snapshot: {
      const m = msg.match;
      w.u32(msg.tick)
        .u8w(Math.max(0, PHASES.indexOf(m.phase)))
        .u16(m.round)
        .u8w(m.overtime)
        .u8w(m.score[0])
        .u8w(m.score[1])
        .u8w(m.team0Side)
        .f32(m.timeLeftSec)
        .u8w(msg.players.length);
      for (const p of msg.players) {
        w.u16(p.id).str(p.name).u8w(p.team)
          .f32(p.x).f32(p.y).f32(p.z).f32(p.vx).f32(p.vy).f32(p.vz)
          .f32(p.yaw).angle16(p.pitch)
          .u8w(p.flags).u8w(p.duck).u8w(p.stamina).u8w(p.hp)
          .u8w(weaponToIndex(p.weaponId)).u8w(p.activeSlot)
          .u8w(weaponToIndex(p.primaryId)).u8w(weaponToIndex(p.secondaryId))
          .u8w(p.ammo).u8w(Math.min(255, p.reserve)).u8w(p.scopeLevel).f32(p.sprayIndex)
          .u16(p.kills).u16(p.deaths)
          .u32(p.lastCmdTick);
      }
      break;
    }
    case MsgType.Events: {
      w.u8w(msg.events.length);
      for (const ev of msg.events) {
        if (ev.type === 'shot') {
          w.u8w(1).u32(ev.tick).u16(ev.shooterId).u8w(weaponToIndex(ev.weaponId));
          w.f32(ev.origin[0]).f32(ev.origin[1]).f32(ev.origin[2]);
          w.f32(ev.end[0]).f32(ev.end[1]).f32(ev.end[2]);
          w.u8w(ev.impacts.length);
          for (const im of ev.impacts) {
            w.f32(im.point[0]).f32(im.point[1]).f32(im.point[2]);
            w.f32(im.normal[0]).f32(im.normal[1]).f32(im.normal[2]);
            w.u8w(im.material).u8w(im.kind === 'exit' ? 1 : 0);
          }
          if (ev.hit) {
            w.u8w(1).u16(ev.hit.targetId).u8w(ev.hit.group).u8w(Math.min(255, ev.hit.damage)).u8w(ev.hit.wallsPenetrated).u8w(ev.hit.killed ? 1 : 0);
          } else {
            w.u8w(0);
          }
        } else if (ev.type === 'kill') {
          w.u8w(2).u32(ev.tick).u16(ev.attackerId).str(ev.attackerName).u16(ev.victimId).str(ev.victimName)
            .u8w(weaponToIndex(ev.weaponId)).u8w(ev.headshot ? 1 : 0).u8w(ev.penetrated);
        } else {
          w.u8w(3).u32(ev.tick).str(ev.title).str(ev.subtitle).u8w(ev.winnerTeam === null ? 255 : ev.winnerTeam);
        }
      }
      break;
    }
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
    case MsgType.WeaponPick:
      return { type, weaponId: indexToWeapon(r.u8r()) };
    case MsgType.Welcome:
      return { type, playerId: r.u16(), tickRate: r.u16(), serverTick: r.u32(), mapId: r.str(), roomId: r.str() };
    case MsgType.Snapshot: {
      const tick = r.u32();
      const match: SnapshotMatch = {
        phase: PHASES[r.u8r()] ?? 'live',
        round: r.u16(),
        overtime: r.u8r(),
        score: [r.u8r(), r.u8r()],
        team0Side: (r.u8r() ? 1 : 0) as 0 | 1,
        timeLeftSec: r.f32(),
      };
      const n = r.u8r();
      const players: SnapshotPlayer[] = [];
      for (let i = 0; i < n; i++) {
        players.push({
          id: r.u16(),
          name: r.str(),
          team: (r.u8r() ? 1 : 0) as TeamIndex,
          x: r.f32(), y: r.f32(), z: r.f32(), vx: r.f32(), vy: r.f32(), vz: r.f32(),
          yaw: r.f32(), pitch: r.angle16(),
          flags: r.u8r(), duck: r.u8r(), stamina: r.u8r(), hp: r.u8r(),
          weaponId: indexToWeapon(r.u8r()),
          activeSlot: (Math.max(1, Math.min(3, r.u8r())) as 1 | 2 | 3),
          primaryId: indexToWeapon(r.u8r()),
          secondaryId: indexToWeapon(r.u8r()),
          ammo: r.u8r(),
          reserve: r.u8r(),
          scopeLevel: r.u8r(),
          sprayIndex: r.f32(),
          kills: r.u16(),
          deaths: r.u16(),
          lastCmdTick: r.u32(),
        });
      }
      return { type, tick, match, players };
    }
    case MsgType.Events: {
      const n = r.u8r();
      const events: SimEvent[] = [];
      for (let i = 0; i < n; i++) {
        const kind = r.u8r();
        if (kind === 1) {
          const tick = r.u32();
          const shooterId = r.u16();
          const weaponId = indexToWeapon(r.u8r());
          const origin: [number, number, number] = [r.f32(), r.f32(), r.f32()];
          const end: [number, number, number] = [r.f32(), r.f32(), r.f32()];
          const impCount = r.u8r();
          const impacts = [];
          for (let j = 0; j < impCount; j++) {
            impacts.push({
              point: [r.f32(), r.f32(), r.f32()] as [number, number, number],
              normal: [r.f32(), r.f32(), r.f32()] as [number, number, number],
              material: r.u8r() as MaterialId,
              kind: (r.u8r() === 1 ? 'exit' : 'entry') as 'entry' | 'exit',
            });
          }
          const hasHit = r.u8r() === 1;
          const hit = hasHit
            ? {
                targetId: r.u16(),
                group: r.u8r() as HitGroup,
                damage: r.u8r(),
                wallsPenetrated: r.u8r(),
                killed: r.u8r() === 1,
              }
            : null;
          events.push({ type: 'shot', tick, shooterId, weaponId, origin, end, impacts, hit });
        } else if (kind === 2) {
          events.push({
            type: 'kill',
            tick: r.u32(),
            attackerId: r.u16(),
            attackerName: r.str(),
            victimId: r.u16(),
            victimName: r.str(),
            weaponId: indexToWeapon(r.u8r()),
            headshot: r.u8r() === 1,
            penetrated: r.u8r(),
          });
        } else if (kind === 3) {
          const tick = r.u32();
          const title = r.str();
          const subtitle = r.str();
          const w = r.u8r();
          events.push({ type: 'banner', tick, title, subtitle, winnerTeam: w === 255 ? null : ((w ? 1 : 0) as TeamIndex) });
        }
      }
      return { type, events };
    }
    case MsgType.Pong:
      return { type, clientTime: r.f64(), serverTime: r.f64(), serverTick: r.u32() };
    case MsgType.Error:
      return { type, code: r.u16(), message: r.str() };
    default:
      throw new Error(`unknown message type ${type}`);
  }
}

export const helloFor = (name: string, room = 'duel'): HelloMsg => ({ type: MsgType.Hello, protocol: PROTOCOL_VERSION, name, room });
