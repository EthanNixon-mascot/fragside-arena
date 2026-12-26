import { describe, expect, it } from 'vitest';
import {
  buildGrayboxMap,
  Buttons,
  CollisionWorld,
  createMoveState,
  decode,
  encode,
  helloFor,
  MsgType,
  playerMove,
  PROTOCOL_VERSION,
  TICK_DT,
  WEAPONS,
  type AnyMsg,
  type SnapshotMsg,
  type UserCmd,
} from '@fragside/shared';
import { Room } from '../src/rooms/Room';

function harness(maxPlayers = 4, botFill = false) {
  const inbox = new Map<number, AnyMsg[]>();
  const kicked = new Map<number, string>();
  const room = new Room({
    roomId: 'test',
    maxPlayers,
    maxQueuedCmds: 32,
    botFill,
    send: (sid, data) => {
      const list = inbox.get(sid) ?? [];
      list.push(decode(data));
      inbox.set(sid, list);
    },
    kick: (sid, reason) => kicked.set(sid, reason),
    now: () => 1234,
  });
  const msgs = (sid: number) => inbox.get(sid) ?? [];
  const last = <T extends AnyMsg['type']>(sid: number, type: T) =>
    msgs(sid).filter((m) => m.type === type).at(-1) as Extract<AnyMsg, { type: T }> | undefined;
  return { room, inbox, kicked, msgs, last };
}

const cmd = (tick: number, buttons: number, yaw = 0): UserCmd => ({ tick, buttons, yaw, pitch: 0, weaponSlot: 0 });

describe('Room', () => {
  it('welcomes players, fills solo rooms with a bot, and swaps bot out when a second human joins', () => {
    const h = harness(4, true);
    h.room.onMessage(1, encode(helloFor('alice')));
    h.room.step();
    const soloSnap = h.last(1, MsgType.Snapshot)!;
    expect(soloSnap.players).toHaveLength(2);
    expect(soloSnap.players.some((p) => (p.flags & 8) !== 0)).toBe(true); // isBot flag

    // Second human joins -> bot is removed and human 1v1 restarts cleanly
    h.room.onMessage(2, encode(helloFor('bob')));
    const w1 = h.last(1, MsgType.Welcome)!;
    const w2 = h.last(2, MsgType.Welcome)!;
    expect(w1.playerId).not.toBe(w2.playerId);
    expect(w1.tickRate).toBe(128);
    h.room.step();
    const s1 = h.last(1, MsgType.Snapshot)!;
    const s2 = h.last(2, MsgType.Snapshot)!;
    expect(s1.players).toHaveLength(2);
    expect(s1.players.every((p) => (p.flags & 8) === 0)).toBe(true);
    expect(s2.tick).toBe(s1.tick);
  });

  it('server movement matches a client-side replay of the same commands (prediction determinism)', () => {
    const h = harness();
    h.room.onMessage(1, encode(helloFor('alice')));
    // Advance past 5 s freeze time into live round so movement is unlocked
    h.room.sim.phase = 'live';
    h.room.sim.phaseEndTime = 999;

    const me = h.last(1, MsgType.Welcome)!.playerId;
    const start = { ...h.room.players.get(me)!.move };
    const map = buildGrayboxMap();
    const world = new CollisionWorld(map);
    const client = createMoveState(start.x, start.y, start.z, start.yaw);

    const cmds: UserCmd[] = [];
    for (let t = 1; t <= 300; t++) {
      let b = Buttons.Forward;
      if (t > 100 && t < 160) b |= Buttons.Left;
      if (t === 120) b |= Buttons.Jump;
      cmds.push(cmd(t, b, start.yaw + t * 0.002));
    }
    for (let i = 0; i < cmds.length; i++) {
      h.room.onMessage(1, encode({ type: MsgType.Input, ackTick: 0, cmds: cmds.slice(Math.max(0, i - 2), i + 1) }));
      h.room.step();
      playerMove(client, cmds[i], world, TICK_DT, { maxSpeedUnits: WEAPONS.ak47.moveSpeedUnits });
    }
    const snap = h.last(1, MsgType.Snapshot) as SnapshotMsg;
    const sp = snap.players.find((p) => p.id === me)!;
    expect(sp.lastCmdTick).toBe(300);
    expect(sp.x).toBeCloseTo(client.x, 4);
    expect(sp.y).toBeCloseTo(client.y, 4);
    expect(sp.z).toBeCloseTo(client.z, 4);
    expect(Math.hypot(sp.x - start.x, sp.z - start.z)).toBeGreaterThan(1);
  });

  it('supports weapon picks during freeze time', () => {
    const h = harness();
    h.room.onMessage(1, encode(helloFor('alice')));
    h.room.onMessage(1, encode({ type: MsgType.WeaponPick, weaponId: 'awm' }));
    h.room.step();
    const snap = h.last(1, MsgType.Snapshot)!;
    expect(snap.players[0].weaponId).toBe('awm');
    expect(snap.players[0].ammo).toBe(WEAPONS.awm.magSize);
  });

  it('drops redundant and banked commands', () => {
    const h = harness();
    h.room.onMessage(1, encode(helloFor('alice')));
    const sess = h.room.sessionOf(1)!;
    h.room.onMessage(1, encode({ type: MsgType.Input, ackTick: 0, cmds: [cmd(1, 0), cmd(2, 0), cmd(3, 0)] }));
    h.room.onMessage(1, encode({ type: MsgType.Input, ackTick: 0, cmds: [cmd(2, 0), cmd(3, 0), cmd(4, 0)] }));
    expect(sess.queue.map((c) => c.tick)).toEqual([1, 2, 3, 4]);
    const burst: UserCmd[] = [];
    for (let t = 5; t < 5 + 200; t++) burst.push(cmd(t, 0));
    for (let i = 0; i < burst.length; i += 50) h.room.onMessage(1, encode({ type: MsgType.Input, ackTick: 0, cmds: burst.slice(i, i + 50) }));
    expect(sess.queue.length).toBeLessThanOrEqual(32);
  });

  it('rejects NaN view angles and clamps pitch', () => {
    const h = harness();
    h.room.onMessage(1, encode(helloFor('alice')));
    const sess = h.room.sessionOf(1)!;
    h.room.onMessage(1, encode({ type: MsgType.Input, ackTick: 0, cmds: [{ ...cmd(1, 0), yaw: NaN }, { ...cmd(2, 0), pitch: 9 }] }));
    expect(sess.queue.map((c) => c.tick)).toEqual([2]);
    expect(sess.queue[0].pitch).toBeCloseTo(1.55);
  });

  it('kicks on protocol mismatch, full room, and malformed packets', () => {
    const h = harness(1);
    h.room.onMessage(1, encode({ type: MsgType.Hello, protocol: PROTOCOL_VERSION + 1, name: 'old', room: 'test' }));
    expect(h.last(1, MsgType.Error)?.code).toBe(1);
    expect(h.kicked.get(1)).toMatch(/protocol/);

    h.room.onMessage(2, encode(helloFor('a')));
    h.room.onMessage(3, encode(helloFor('b')));
    expect(h.last(3, MsgType.Error)?.code).toBe(2);
    expect(h.kicked.get(3)).toMatch(/full/);

    h.room.onMessage(2, new Uint8Array([200, 1, 2]));
    expect(h.kicked.get(2)).toMatch(/malformed/);
  });

  it('answers pings and frees slots on leave', () => {
    const h = harness(1);
    h.room.onMessage(1, encode(helloFor('a')));
    h.room.onMessage(1, encode({ type: MsgType.Ping, clientTime: 42.5 }));
    const pong = h.last(1, MsgType.Pong)!;
    expect(pong.clientTime).toBe(42.5);
    expect(pong.serverTime).toBe(1234);
    h.room.removeSession(1);
    expect(h.room.playerCount).toBe(0);
    h.room.onMessage(2, encode(helloFor('b')));
    expect(h.last(2, MsgType.Welcome)).toBeDefined();
  });

  it('sanitizes names', () => {
    const h = harness();
    h.room.onMessage(1, encode(helloFor('<script>\u0007' + 'x'.repeat(50))));
    expect([...h.room.players.values()][0].name).toBe('script' + 'x'.repeat(18));
    h.room.onMessage(2, encode(helloFor('   ')));
    expect([...h.room.players.values()][1].name).toBe('Player');
  });
});
