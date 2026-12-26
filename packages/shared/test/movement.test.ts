import { describe, expect, it } from 'vitest';
import { buildGrayboxMap, Buttons, CollisionWorld, createMoveState, horizontalSpeedUnits, hullHeight, MaterialId, MOVE, playerMove, TICK_DT, type UserCmd } from '../src/index';
import { Vector3 } from 'three';
import { pushRamp, testWorld } from './helpers';

const cmd = (buttons: number, yaw = 0, tick = 0): UserCmd => ({ tick, buttons, yaw, pitch: 0, weaponSlot: 0 });
const PARAMS = { maxSpeedUnits: 215 };

function run(seconds: number, fn: (t: number) => UserCmd, s = createMoveState(), world = testWorld().world) {
  const ticks = Math.round(seconds / TICK_DT);
  for (let i = 0; i < ticks; i++) playerMove(s, fn(i * TICK_DT), world, TICK_DT, PARAMS);
  return s;
}

describe('CS:GO movement', () => {
  it('accelerates to weapon max speed (AK 215 u/s)', () => {
    const s = run(1.0, () => cmd(Buttons.Forward));
    expect(horizontalSpeedUnits(s)).toBeGreaterThan(205);
    expect(horizontalSpeedUnits(s)).toBeLessThanOrEqual(215.5);
    expect(s.z).toBeLessThan(-3); // yaw 0 → forward is -Z
    expect(s.grounded).toBe(true);
  });

  it('walk and crouch speeds follow CS fractions', () => {
    const w = run(1.0, () => cmd(Buttons.Forward | Buttons.Walk));
    expect(horizontalSpeedUnits(w)).toBeCloseTo(215 * MOVE.walkFraction, 0);
    const c = run(1.0, () => cmd(Buttons.Forward | Buttons.Duck));
    expect(horizontalSpeedUnits(c)).toBeCloseTo(215 * MOVE.duckFraction, 0);
  });

  it('friction stops a running player in under 0.5 s', () => {
    const s = run(1.0, () => cmd(Buttons.Forward));
    run(0.5, () => cmd(0), s);
    expect(horizontalSpeedUnits(s)).toBe(0);
  });

  it('counter-strafing reaches the accuracy threshold quickly (< 0.15 s)', () => {
    const s = run(1.0, () => cmd(Buttons.Right));
    let t = 0;
    const world = testWorld().world;
    while (horizontalSpeedUnits(s) > 215 * MOVE.accurateSpeedFraction && t < 1) {
      playerMove(s, cmd(Buttons.Left), world, TICK_DT, PARAMS);
      t += TICK_DT;
    }
    expect(t).toBeLessThan(0.15);
  });

  it('jumps ~57 units high and lands; holding jump does not auto-bhop', () => {
    const world = testWorld().world;
    const s = createMoveState();
    let apex = 0;
    let jumps = 0;
    for (let i = 0; i < 256; i++) {
      const ev = playerMove(s, cmd(Buttons.Jump), world, TICK_DT, PARAMS);
      if (ev.jumped) jumps++;
      apex = Math.max(apex, s.y);
    }
    expect(jumps).toBe(1);
    expect(apex).toBeGreaterThan(1.4);
    expect(apex).toBeLessThan(1.5);
    expect(s.grounded).toBe(true);
    expect(s.y).toBeCloseTo(0, 3);
  });

  it('single-tick jump presses (mouse wheel) each trigger a jump when grounded', () => {
    const world = testWorld().world;
    const s = createMoveState();
    let jumps = 0;
    for (let i = 0; i < 512; i++) {
      const press = i % 100 === 0; // wheel tick every ~0.8 s
      if (playerMove(s, cmd(press ? Buttons.Jump : 0), world, TICK_DT, PARAMS).jumped) jumps++;
    }
    expect(jumps).toBe(6);
  });

  it('landing applies CS-style slowdown & stamina penalty then recovers to full speed', () => {
    const world = testWorld().world;
    const s = run(1.0, () => cmd(Buttons.Forward), createMoveState(), world);
    const speedBeforeJump = horizontalSpeedUnits(s);
    expect(speedBeforeJump).toBeGreaterThan(205);

    playerMove(s, cmd(Buttons.Forward | Buttons.Jump), world, TICK_DT, PARAMS);
    let landSpeed = 0;
    let speedOnLand = 0;
    for (let i = 0; i < 200; i++) {
      const ev = playerMove(s, cmd(Buttons.Forward), world, TICK_DT, PARAMS);
      if (ev.landed) {
        landSpeed = ev.landSpeed;
        speedOnLand = horizontalSpeedUnits(s);
        break;
      }
    }
    expect(landSpeed).toBeGreaterThan(6.5);
    expect(s.stamina).toBeGreaterThan(15);
    // Landing cuts horizontal velocity noticeably (~25%)
    expect(speedOnLand).toBeLessThan(speedBeforeJump * 0.82);

    // Within 0.8 s of running on flat ground, stamina recovers and player returns to full speed
    run(0.8, () => cmd(Buttons.Forward), s, world);
    expect(s.stamina).toBe(0);
    expect(horizontalSpeedUnits(s)).toBeGreaterThan(205);
  });

  it('walls stop you and you slide along them', () => {
    const { world } = testWorld([{ c: [0, 1.5, -3], s: [20, 3, 0.5], m: MaterialId.Concrete }]);
    const s = run(2.0, () => cmd(Buttons.Forward), createMoveState(), world);
    expect(s.z).toBeGreaterThan(-3 + 0.25 + MOVE.radius - 0.02);
    // diagonal into the wall: keep tangential motion
    const d = run(2.0, () => cmd(Buttons.Forward | Buttons.Right), createMoveState(), world);
    expect(d.x).toBeGreaterThan(3);
  });

  it('steps up stairs (≤ 18 u) but not taller ledges', () => {
    const { world } = testWorld([
      { c: [0, 0.15, -2], s: [4, 0.3, 1], m: MaterialId.Concrete },
      { c: [0, 0.3, -2.75], s: [4, 0.6, 0.5], m: MaterialId.Concrete },
      { c: [0, 0.45, -13], s: [4, 0.9, 20], m: MaterialId.Concrete },
    ]);
    const s = run(2.0, () => cmd(Buttons.Forward), createMoveState(), world);
    expect(s.y).toBeGreaterThan(0.85);
    const tall = testWorld([{ c: [0, 0.35, -2], s: [4, 0.7, 1], m: MaterialId.Concrete }]).world;
    const t = run(2.0, () => cmd(Buttons.Forward), createMoveState(), tall);
    expect(t.y).toBeLessThan(0.05);
  });

  it('walks up ramps', () => {
    const { world } = testWorld([{ c: [0, 0.6, -16], s: [3, 1.2, 20], m: MaterialId.Concrete }], (out, mats) =>
      pushRamp(out, mats, [0, 0, -4], [3, 1.2, 4], MaterialId.Wood, 0),
    );
    const s = run(2.0, () => cmd(Buttons.Forward), createMoveState(), world);
    expect(s.y).toBeCloseTo(1.2, 2);
    expect(s.grounded).toBe(true);
  });

  it('cannot stand up under a low ceiling', () => {
    const { world } = testWorld([{ c: [0, 1.6, 0], s: [4, 0.2, 4], m: MaterialId.Concrete }]);
    const s = createMoveState();
    run(0.3, () => cmd(Buttons.Duck), s, world);
    expect(s.ducked).toBe(true);
    run(0.3, () => cmd(0), s, world);
    expect(s.ducked).toBe(true);
  });

  it('is deterministic (prediction replays match exactly)', () => {
    const { world } = testWorld([{ c: [1, 1, -4], s: [1, 2, 1], m: MaterialId.Brick }]);
    const pattern = (t: number) => cmd((Math.floor(t * 4) % 2 ? Buttons.Forward : Buttons.Forward | Buttons.Right) | (Math.floor(t * 3) % 3 === 0 ? Buttons.Jump : 0), t * 0.5);
    const a = run(3, pattern, createMoveState(), world);
    const b = run(3, pattern, createMoveState(), world);
    expect(a).toEqual(b);
  });

  it('stays grounded walking down a ramp, falls off a high ledge', () => {
    const { world } = testWorld([{ c: [0, 0.6, 4], s: [3, 1.2, 4], m: MaterialId.Concrete }], (out, mats) =>
      pushRamp(out, mats, [0, 0, 0], [3, 1.2, 4], MaterialId.Wood, Math.PI),
    );
    // start on the platform at z=4 facing -Z, walk down the ramp
    const s = createMoveState(0, 1.2, 4.5);
    let airborneTicks = 0;
    for (let i = 0; i < 256; i++) {
      playerMove(s, cmd(Buttons.Forward), world, TICK_DT, PARAMS);
      if (!s.grounded) airborneTicks++;
    }
    expect(s.y).toBeCloseTo(0, 2);
    expect(airborneTicks).toBeLessThan(4);

    const ledge = testWorld([{ c: [0, 1, 0], s: [4, 2, 4], m: MaterialId.Concrete }]).world;
    const f = createMoveState(0, 2, 0);
    let fell = false;
    for (let i = 0; i < 128; i++) {
      playerMove(f, cmd(Buttons.Forward), ledge, TICK_DT, PARAMS);
      if (!f.grounded) fell = true;
    }
    expect(fell).toBe(true);
    expect(f.y).toBeCloseTo(0, 2);
  });

  it('soak: 60 s of random movement on the graybox never ends inside geometry or below the floor', () => {
    const map = buildGrayboxMap();
    const world = new CollisionWorld(map);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const spawn of map.spawns) {
      const s = createMoveState(spawn.x, spawn.y, spawn.z, spawn.yaw);
      let buttons = Buttons.Forward;
      let yaw = spawn.yaw;
      for (let i = 0; i < 60 * 128; i++) {
        if (i % 40 === 0) {
          buttons = [Buttons.Forward, Buttons.Forward | Buttons.Left, Buttons.Forward | Buttons.Right, Buttons.Back, Buttons.Left, Buttons.Right][Math.floor(rnd() * 6)];
          if (rnd() < 0.25) buttons |= Buttons.Jump;
          if (rnd() < 0.15) buttons |= Buttons.Duck;
          yaw += (rnd() - 0.5) * 2.5;
        }
        playerMove(s, cmd(buttons, yaw, i), world, TICK_DT, PARAMS);
        expect(s.y).toBeGreaterThan(-0.05);
        expect(world.capsuleBlocked(new Vector3(s.x, s.y, s.z), MOVE.radius, hullHeight(s), 0.02)).toBe(false);
        expect(Math.abs(s.x)).toBeLessThan(13.1);
        expect(Math.abs(s.z)).toBeLessThan(22.1);
      }
    }
  });
});
