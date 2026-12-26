import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import {
  ByteReader,
  ByteWriter,
  createHitboxSet,
  decideTimeout,
  decode,
  encode,
  HitGroup,
  MatchScore,
  MsgType,
  poseHitboxes,
  raycastHitboxes,
  type AnyMsg,
} from '../src/index';
import { v } from './helpers';

describe('hitboxes', () => {
  const pose = (duckAmount = 0, yaw = 0) => poseHitboxes(createHitboxSet(), { x: 0, y: 0, z: -10, yaw, pitch: 0, duckAmount });
  const FWD = new Vector3(0, 0, -1);

  it('head, chest, stomach and legs are where you expect', () => {
    expect(raycastHitboxes(v(0, 1.68, 0), FWD, pose())?.group).toBe(HitGroup.Head);
    expect(raycastHitboxes(v(0, 1.3, 0), FWD, pose())?.group).toBe(HitGroup.Chest);
    expect(raycastHitboxes(v(0, 1.0, 0), FWD, pose())?.group).toBe(HitGroup.Stomach);
    expect(raycastHitboxes(v(0.12, 0.3, 0), FWD, pose())?.group).toBe(HitGroup.Leg);
    expect(raycastHitboxes(v(0, 1.95, 0), FWD, pose())).toBeNull();
    expect(raycastHitboxes(v(0.6, 1.3, 0), FWD, pose())).toBeNull();
  });

  it('crouching lowers the head below standing head height', () => {
    expect(raycastHitboxes(v(0, 1.68, 0), FWD, pose(1))).toBeNull();
    const crouchHead = raycastHitboxes(v(0, 1.2, 0), FWD, pose(1));
    expect(crouchHead?.group).toBe(HitGroup.Head);
  });

  it('hitboxes rotate with yaw (side-on target is narrower)', () => {
    const side = pose(0, Math.PI / 2);
    expect(raycastHitboxes(v(0.25, 1.3, 0), FWD, side)).toBeNull();
    expect(raycastHitboxes(v(0, 1.3, 0), FWD, side)).not.toBeNull();
  });
});

describe('match rules (MR12 + MR3 overtime, never a draw)', () => {
  it('first to 13 wins regulation; sides switch after round 12', () => {
    const m = new MatchScore();
    let switched = 0;
    for (let i = 0; i < 12; i++) if (m.recordRound(0).sidesSwitched) switched++;
    expect(switched).toBe(1);
    expect(m.sideOf(0)).toBe(1);
    const res = m.recordRound(0);
    expect(res.matchOver).toBe(true);
    expect(res.winner).toBe(0);
    expect(m.score).toEqual([13, 0]);
  });

  it('12–12 starts overtime (first to 16), switching after 3 OT rounds', () => {
    const m = new MatchScore();
    let otStarted = false;
    for (let i = 0; i < 12; i++) { m.recordRound(0); otStarted ||= m.recordRound(1).overtimeStarted; }
    expect(m.score).toEqual([12, 12]);
    expect(otStarted).toBe(true);
    expect(m.overtime).toBe(1);
    expect(m.winsNeeded).toBe(16);
    const sideBefore = m.sideOf(0);
    m.recordRound(0); m.recordRound(1); const third = m.recordRound(0);
    expect(third.sidesSwitched).toBe(true);
    expect(m.sideOf(0)).not.toBe(sideBefore);
    m.recordRound(1); m.recordRound(1); m.recordRound(0); // 15–15 → OT2
    expect(m.overtime).toBe(2);
    expect(m.winsNeeded).toBe(19);
  });

  it('10 000 random matches always produce a winner', () => {
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let n = 0; n < 10000; n++) {
      const m = new MatchScore();
      let over = false;
      let guard = 0;
      while (!over && guard++ < 500) over = m.recordRound(rnd() < 0.5 ? 0 : 1).matchOver;
      expect(over).toBe(true);
      expect(m.winner).not.toBeNull();
      expect(m.score[m.winner!]).toBeGreaterThan(m.score[1 - m.winner!]);
    }
  });

  it('timeouts go to alive → HP → damage → first damage; otherwise replay', () => {
    expect(decideTimeout({ alive: [1, 1], hp: [80, 40], damage: [0, 0], firstDamage: null })).toBe(0);
    expect(decideTimeout({ alive: [2, 1], hp: [10, 100], damage: [0, 0], firstDamage: null })).toBe(0);
    expect(decideTimeout({ alive: [1, 1], hp: [100, 100], damage: [20, 40], firstDamage: 0 })).toBe(1);
    expect(decideTimeout({ alive: [1, 1], hp: [100, 100], damage: [0, 0], firstDamage: null })).toBeNull();
  });
});

describe('protocol', () => {
  it('round-trips every message type', () => {
    const msgs: AnyMsg[] = [
      { type: MsgType.Hello, protocol: 2, name: 'Ethan ★', room: 'duel' },
      { type: MsgType.Input, ackTick: 1234, cmds: [{ tick: 10, buttons: 0b1011, yaw: 1.25, pitch: -0.5, weaponSlot: 2 }] },
      { type: MsgType.Ping, clientTime: 123456.789 },
      { type: MsgType.WeaponPick, weaponId: 'awm' },
      { type: MsgType.Welcome, playerId: 3, tickRate: 128, serverTick: 99, mapId: 'fs_duel_graybox', roomId: 'r1' },
      {
        type: MsgType.Snapshot,
        tick: 77,
        match: { phase: 'live', round: 3, overtime: 0, score: [2, 0], team0Side: 0, timeLeftSec: 42.5 },
        players: [{
          id: 3, name: 'Ethan', team: 0,
          x: 1.5, y: 0, z: -2.25, vx: 1, vy: 0, vz: 0, yaw: 0.5, pitch: 0.25,
          flags: 5, duck: 128, stamina: 45, hp: 100,
          weaponId: 'ak47', activeSlot: 1, primaryId: 'ak47', secondaryId: 'usp',
          ammo: 28, reserve: 90, scopeLevel: 0, sprayIndex: 2.5,
          kills: 2, deaths: 0, lastCmdTick: 70,
        }],
      },
      {
        type: MsgType.Events,
        events: [
          {
            type: 'shot',
            tick: 77,
            shooterId: 3,
            weaponId: 'ak47',
            origin: [0, 1.5, 4],
            end: [0, 1.5, -4],
            impacts: [{ point: [0, 1.5, 0], normal: [0, 0, 1], material: 2, kind: 'entry' }],
            hit: { targetId: 4, group: 0, damage: 100, wallsPenetrated: 1, killed: true },
          },
          {
            type: 'kill',
            tick: 77,
            attackerId: 3,
            attackerName: 'Ethan',
            victimId: 4,
            victimName: 'Bot',
            weaponId: 'ak47',
            headshot: true,
            penetrated: 1,
          },
          {
            type: 'banner',
            tick: 77,
            title: 'ROUND WON',
            subtitle: 'Elimination',
            winnerTeam: 0,
          },
        ],
      },
      { type: MsgType.Pong, clientTime: 1.5, serverTime: 2.5, serverTick: 300 },
      { type: MsgType.Error, code: 2, message: 'room full' },
    ];
    for (const m of msgs) {
      const back = decode(encode(m)) as any;
      if (m.type === MsgType.Snapshot) {
        expect(back.players[0].pitch).toBeCloseTo(0.25, 4);
        back.players[0].pitch = 0.25;
      }
      if (m.type === MsgType.Input) {
        expect(back.cmds[0].yaw).toBeCloseTo(1.25, 5);
        back.cmds[0].yaw = 1.25;
      }
      expect(back).toEqual(m);
    }
  });

  it('rejects truncated packets', () => {
    const bytes = encode({ type: MsgType.Welcome, playerId: 3, tickRate: 128, serverTick: 99, mapId: 'x', roomId: 'y' });
    expect(() => decode(bytes.subarray(0, 4))).toThrow();
  });

  it('writer grows past its initial capacity', () => {
    const w = new ByteWriter(4);
    for (let i = 0; i < 100; i++) w.u32(i);
    const r = new ByteReader(w.finish());
    for (let i = 0; i < 100; i++) expect(r.u32()).toBe(i);
  });
});
