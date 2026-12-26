import { describe, expect, it } from 'vitest';
import {
  buildGrayboxMap,
  Buttons,
  CollisionWorld,
  hasVisualLineOfSight,
  MatchSim,
  MaterialId,
  TICK_RATE,
  type ShotEvent,
  type UserCmd,
} from '../src/index';
import { Vector3 } from 'three';
import { testWorld } from './helpers';

describe('MatchSim & BotBrain', () => {
  it('bot exits U-shaped brick spawn bunker cleanly and advances toward mid', () => {
    const map = buildGrayboxMap();
    const world = new CollisionWorld(map);
    const sim = new MatchSim({ mode: 'duel', map, world });
    const human = sim.addPlayer({ name: 'Human', team: 0 });
    const bot = sim.addPlayer({ name: 'Bot', team: 1, isBot: true, difficulty: 'challenging' });
    sim.phase = 'live';
    sim.phaseEndTime = 60;

    const spawnX = bot.move.x;
    const spawnZ = bot.move.z;
    const cmds = new Map<number, UserCmd>();

    // Run 5 seconds (640 ticks) of live gameplay with human staying in their own spawn bunker
    for (let i = 0; i < 5 * TICK_RATE; i++) {
      cmds.set(human.id, { tick: i + 1, buttons: 0, yaw: 0, pitch: 0, weaponSlot: 0 });
      sim.step(cmds);
    }

    // Bot started at z = -19.5 inside the U-shaped brick bunker (wall at z = -17.2) and must
    // have navigated around the bunker opening and well out into the arena (< -15 -> > -15).
    const distFromSpawn = Math.hypot(bot.move.x - spawnX, bot.move.z - spawnZ);
    expect(distFromSpawn).toBeGreaterThan(6.0);
    expect(bot.move.z).toBeGreaterThan(-15.5);
  });

  it('bot NEVER shoots through an opaque wall when it lacks visual line-of-sight', () => {
    const { map, world } = testWorld([{ c: [0, 1.5, 0], s: [8, 3, 0.4], m: MaterialId.Brick }]);
    const sim = new MatchSim({ mode: 'training', map, world });
    const human = sim.addPlayer({
      name: 'Human',
      team: 0,
      trainingSpawn: { x: 0, y: 0, z: 4, yaw: 0 },
    });
    const bot = sim.addPlayer({
      name: 'Bot',
      team: 1,
      isBot: true,
      difficulty: 'hard',
      trainingSpawn: { x: 0, y: 0, z: -4, yaw: Math.PI },
    });
    // Constrain nav or verify before bot walks around the 8 m wall (first 0.8 s)
    expect(hasVisualLineOfSight(world, new Vector3(0, 1.6, -4), new Vector3(0, 1.6, 4))).toBe(false);

    const cmds = new Map<number, UserCmd>();
    let botShotsWhileBlocked = 0;
    for (let i = 0; i < 90; i++) {
      cmds.set(human.id, { tick: i + 1, buttons: 0, yaw: 0, pitch: 0, weaponSlot: 0 });
      const evs = sim.step(cmds);
      const hasLOS = hasVisualLineOfSight(
        world,
        new Vector3(bot.move.x, 1.6, bot.move.z),
        new Vector3(human.move.x, 1.6, human.move.z),
      );
      for (const e of evs) {
        if (e.type === 'shot' && e.shooterId === bot.id && !hasLOS) {
          botShotsWhileBlocked++;
        }
      }
    }
    expect(botShotsWhileBlocked).toBe(0);
    expect(human.hp).toBe(100);
  });

  it('bot sees through transparent Glass and engages in open line-of-sight', () => {
    const { map, world } = testWorld([{ c: [0, 1.5, 0], s: [4, 3, 0.02], m: MaterialId.Glass }]);
    expect(hasVisualLineOfSight(world, new Vector3(0, 1.6, -5), new Vector3(0, 1.6, 5))).toBe(true);

    const sim = new MatchSim({ mode: 'training', map, world });
    const human = sim.addPlayer({
      name: 'Human',
      team: 0,
      trainingSpawn: { x: 0, y: 0, z: 5, yaw: 0 },
    });
    sim.addPlayer({
      name: 'Bot',
      team: 1,
      isBot: true,
      difficulty: 'challenging',
      primary: 'ak47',
      trainingSpawn: { x: 0, y: 0, z: -5, yaw: Math.PI },
    });

    const cmds = new Map<number, UserCmd>();
    let shots = 0;
    let hitsOnHuman = 0;
    for (let i = 0; i < 2 * TICK_RATE; i++) {
      cmds.set(human.id, { tick: i + 1, buttons: 0, yaw: 0, pitch: 0, weaponSlot: 0 });
      for (const e of sim.step(cmds)) {
        if (e.type === 'shot') {
          shots++;
          if (e.hit?.targetId === human.id) hitsOnHuman++;
        }
      }
    }
    expect(shots).toBeGreaterThan(0);
    expect(hitsOnHuman).toBeGreaterThan(0);
  });

  it('fires through penetrable wood cover, scores wallbang kill, and advances MR12 round', () => {
    const { map, world } = testWorld([{ c: [0, 1.2, 0], s: [4, 2.4, 0.04], m: MaterialId.Wood }]);
    map.spawns = [
      { side: 0, x: 0, y: 0, z: 4, yaw: 0 },
      { side: 1, x: 0, y: 0, z: -4, yaw: Math.PI },
    ];
    const sim = new MatchSim({ mode: 'duel', map, world });
    const shooter = sim.addPlayer({ name: 'Shooter', team: 0, primary: 'awm' });
    const target = sim.addPlayer({ name: 'Target', team: 1, isBot: true, behavior: 'dummy_static' });
    sim.phase = 'live';
    sim.phaseEndTime = 60;
    // Let AWM finish draw time, scope in, and fire a wallbang headshot (eye ~1.626 -> head ~1.66)
    const cmds = new Map<number, UserCmd>();
    for (let i = 0; i < 180; i++) {
      const buttons = i === 165 ? Buttons.Attack2 : i === 175 ? Buttons.Attack : 0;
      cmds.set(shooter.id, { tick: i + 1, buttons, yaw: 0, pitch: 0.004, weaponSlot: 0 });
      const evs = sim.step(cmds);
      for (const e of evs) {
        if (e.type === 'shot') {
          const se = e as ShotEvent;
          expect(se.hit).not.toBeNull();
          expect(se.hit!.wallsPenetrated).toBe(1);
          expect(se.hit!.killed).toBe(true);
        }
      }
    }
    expect(target.alive).toBe(false);
    expect(sim.score.score).toEqual([1, 0]);
    expect(sim.phase).toBe('round_end');
  });

  it('shooting while running reduces movement speed with caliber weight and recovers when ceasing fire', () => {
    const { map, world } = testWorld();
    const sim = new MatchSim({ mode: 'training', map, world });
    const p = sim.addPlayer({ name: 'Runner', team: 0, primary: 'ak47', trainingSpawn: { x: 0, y: 0, z: 30, yaw: 0 } });
    const cmds = new Map<number, UserCmd>();

    // Sprint forward for 1.2 s (past 1.0 s AK-47 draw time) to reach full 215 u/s run speed
    let tick = 0;
    for (let i = 0; i < 160; i++) {
      cmds.set(p.id, { tick: ++tick, buttons: Buttons.Forward, yaw: 0, pitch: 0, weaponSlot: 0 });
      sim.step(cmds);
    }
    const sprintSpeed = Math.hypot(p.move.vx, p.move.vz) * 39.37;
    expect(sprintSpeed).toBeGreaterThan(208);

    // Hold trigger while running for 0.65 s (~7 AK-47 shots) -> speed drops noticeably
    for (let i = 0; i < 84; i++) {
      cmds.set(p.id, { tick: ++tick, buttons: Buttons.Forward | Buttons.Attack, yaw: 0, pitch: 0, weaponSlot: 0 });
      sim.step(cmds);
    }
    const firingSpeed = Math.hypot(p.move.vx, p.move.vz) * 39.37;
    expect(firingSpeed).toBeLessThan(sprintSpeed * 0.85);
    expect(p.move.stamina).toBeGreaterThan(15);

    // Release trigger while continuing to run for 0.8 s -> recovers to full 215 u/s sprint
    for (let i = 0; i < 104; i++) {
      cmds.set(p.id, { tick: ++tick, buttons: Buttons.Forward, yaw: 0, pitch: 0, weaponSlot: 0 });
      sim.step(cmds);
    }
    const recoveredSpeed = Math.hypot(p.move.vx, p.move.vz) * 39.37;
    expect(p.move.stamina).toBe(0);
    expect(recoveredSpeed).toBeGreaterThan(208);
  });
});
