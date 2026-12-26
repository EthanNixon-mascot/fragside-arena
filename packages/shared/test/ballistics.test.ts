import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import {
  advanceRecoil,
  computeDamage,
  createMoveState,
  createWeaponRuntime,
  currentInaccuracy,
  hashSeed,
  HitGroup,
  MaterialId,
  penetrationCost,
  recoverWeapon,
  shotDirection,
  traceBullet,
  tryFire,
  viewForward,
  WEAPONS,
} from '../src/index';
import { target, testWorld, v } from './helpers';

const FWD = new Vector3(0, 0, -1);
const EYE = v(0, 1.45, 0); // chest height of the target

function wallWorld(thickness: number, m: MaterialId) {
  return testWorld([{ c: [0, 1.5, -5], s: [6, 3, thickness], m }]).world;
}

describe('damage model', () => {
  it('AK one-taps an armored head at 10 m, M4 does not', () => {
    expect(computeDamage(WEAPONS.ak47, HitGroup.Head, 10, 1, true)).toBeGreaterThanOrEqual(100);
    expect(computeDamage(WEAPONS.m4a1, HitGroup.Head, 10, 1, true)).toBeLessThan(100);
  });
  it('AWM kills on chest/stomach but not legs', () => {
    expect(computeDamage(WEAPONS.awm, HitGroup.Chest, 20, 1, true)).toBeGreaterThanOrEqual(100);
    expect(computeDamage(WEAPONS.awm, HitGroup.Leg, 20, 1, true)).toBeLessThan(100);
  });
  it('Desert Eagle one-taps heads', () => {
    expect(computeDamage(WEAPONS.deagle, HitGroup.Head, 15, 1, true)).toBeGreaterThanOrEqual(100);
  });
  it('range falloff reduces damage', () => {
    expect(computeDamage(WEAPONS.mp5sd, HitGroup.Chest, 40, 1, true)).toBeLessThan(computeDamage(WEAPONS.mp5sd, HitGroup.Chest, 2, 1, true));
  });
});

describe('penetration', () => {
  it('cost scales with thickness and material resistance', () => {
    expect(penetrationCost(0.1, MaterialId.Wood)).toBeCloseTo(0.6);
    expect(penetrationCost(0.08, MaterialId.Concrete)).toBeCloseTo(1.6);
    expect(penetrationCost(0.05, MaterialId.Steel)).toBe(Infinity);
  });

  it('no wall: clean hit at full damage', () => {
    const world = testWorld().world;
    const r = traceBullet(world, EYE, FWD, WEAPONS.ak47, [target(7, 0, -10)]);
    expect(r.hit?.targetId).toBe(7);
    expect(r.hit?.group).toBe(HitGroup.Chest);
    expect(r.hit?.wallsPenetrated).toBe(0);
  });

  it('AK wallbangs 8 cm concrete with reduced damage; USP cannot', () => {
    const world = wallWorld(0.08, MaterialId.Concrete);
    const clean = traceBullet(testWorld().world, EYE, FWD, WEAPONS.ak47, [target(1, 0, -10)]);
    const ak = traceBullet(world, EYE, FWD, WEAPONS.ak47, [target(1, 0, -10)]);
    expect(ak.hit).not.toBeNull();
    expect(ak.hit!.wallsPenetrated).toBe(1);
    expect(ak.hit!.damage).toBeLessThan(clean.hit!.damage);
    expect(ak.impacts.map((i) => i.kind)).toEqual(['entry', 'exit']);
    const usp = traceBullet(world, EYE, FWD, WEAPONS.usp, [target(1, 0, -10)]);
    expect(usp.hit).toBeNull();
    expect(usp.end.z).toBeCloseTo(-4.96, 2);
  });

  it('25 cm brick stops even the AWM; steel stops everything', () => {
    expect(traceBullet(wallWorld(0.25, MaterialId.Brick), EYE, FWD, WEAPONS.awm, [target(1, 0, -10)]).hit).toBeNull();
    expect(traceBullet(wallWorld(0.02, MaterialId.Steel), EYE, FWD, WEAPONS.awm, [target(1, 0, -10)]).hit).toBeNull();
  });

  it('glass and drywall barely slow rifles; wood beats concrete', () => {
    const t = () => [target(1, 0, -10)];
    const glass = traceBullet(wallWorld(0.02, MaterialId.Glass), EYE, FWD, WEAPONS.m4a1, t()).hit!;
    const drywall = traceBullet(wallWorld(0.1, MaterialId.Drywall), EYE, FWD, WEAPONS.m4a1, t()).hit!;
    const concrete = traceBullet(wallWorld(0.08, MaterialId.Concrete), EYE, FWD, WEAPONS.m4a1, t()).hit!;
    expect(glass.damage).toBeGreaterThan(drywall.damage);
    expect(drywall.damage).toBeGreaterThan(concrete.damage);
  });

  it('target in front of the wall is hit before the wall', () => {
    const world = wallWorld(0.08, MaterialId.Concrete);
    const r = traceBullet(world, EYE, FWD, WEAPONS.ak47, [target(3, 0, -3)]);
    expect(r.hit?.targetId).toBe(3);
    expect(r.impacts).toHaveLength(0);
  });

  it('stacked walls consume penetration power (two 8 cm concrete walls stop an AK)', () => {
    const world = testWorld([
      { c: [0, 1.5, -5], s: [6, 3, 0.08], m: MaterialId.Concrete },
      { c: [0, 1.5, -7], s: [6, 3, 0.08], m: MaterialId.Concrete },
    ]).world;
    expect(traceBullet(world, EYE, FWD, WEAPONS.ak47, [target(1, 0, -10)]).hit).toBeNull();
  });
});

describe('spread & recoil', () => {
  it('spread is deterministic for a given seed', () => {
    const a = shotDirection(new Vector3(), 0.3, 0.1, { pitch: 1, yaw: -0.5 }, 2, hashSeed(4, 17));
    const b = shotDirection(new Vector3(), 0.3, 0.1, { pitch: 1, yaw: -0.5 }, 2, hashSeed(4, 17));
    const c = shotDirection(new Vector3(), 0.3, 0.1, { pitch: 1, yaw: -0.5 }, 2, hashSeed(4, 18));
    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
  });

  it('zero inaccuracy and zero recoil fires exactly at the crosshair', () => {
    const d = shotDirection(new Vector3(), 1.1, -0.2, { pitch: 0, yaw: 0 }, 0, 1);
    const f = viewForward(new Vector3(), 1.1, -0.2);
    expect(d.distanceTo(f)).toBeLessThan(1e-9);
  });

  it('standing first shot is accurate; running is not; counter-strafed speed is accurate', () => {
    const def = WEAPONS.ak47;
    const rt = createWeaponRuntime(def);
    const mv = createMoveState();
    expect(currentInaccuracy(def, rt, mv)).toBeCloseTo(def.spread.stand);
    mv.vx = 215 / 39.37;
    expect(currentInaccuracy(def, rt, mv)).toBeCloseTo(def.spread.stand + def.spread.move);
    mv.vx = (215 * 0.3) / 39.37;
    expect(currentInaccuracy(def, rt, mv)).toBeCloseTo(def.spread.stand);
  });

  it('AK fires exactly 10 rounds per second at 128 tick and the spray climbs then resets', () => {
    const def = WEAPONS.ak47;
    const rt = createWeaponRuntime(def, 0);
    rt.drawEnd = 0;
    let shots = 0;
    for (let i = 0; i < 128; i++) {
      const now = i / 128;
      if (tryFire(def, rt, now, true) === 'ok') {
        shots++;
        advanceRecoil(def, rt);
      }
      recoverWeapon(def, rt, now, 1 / 128);
    }
    expect(shots).toBe(10);
    expect(rt.sprayIndex).toBeGreaterThan(8);
    for (let i = 128; i < 256; i++) recoverWeapon(def, rt, i / 128, 1 / 128);
    expect(rt.sprayIndex).toBe(0);
  });

  it('semi-autos require releasing the trigger', () => {
    const def = WEAPONS.deagle;
    const rt = createWeaponRuntime(def, 0);
    rt.drawEnd = 0;
    expect(tryFire(def, rt, 0, true)).toBe('ok');
    expect(tryFire(def, rt, 1, true)).toBe('latched');
    tryFire(def, rt, 1.01, false);
    expect(tryFire(def, rt, 1.02, true)).toBe('ok');
  });
});
