import { Vector3 } from 'three';
import { BotBrain, NavGrid, type BotBehavior, type BotDifficulty } from '../bot/BotBrain';
import { CollisionWorld } from '../collision/CollisionWorld';
import { MAX_REWIND_TICKS, TICK_DT } from '../constants';
import { createHitboxSet, HitGroup, poseHitboxes, raycastHitboxes, type PosedCapsule } from '../hitboxes/Hitboxes';
import type { MapData } from '../maps/MapData';
import { MaterialId } from '../materials';
import { decideTimeout, DEFAULT_FORMAT, MatchScore, type MatchFormat, type RoundResultInfo, type TeamIndex } from '../match/MatchRules';
import { hashSeed } from '../math/rng';
import { Buttons, createMoveState, eyeHeight, MOVE, playerMove, type MoveEvents, type PlayerMoveState, type UserCmd } from '../movement/PlayerMove';
import {
  advanceRecoil,
  applyShotSlowdown,
  createWeaponRuntime,
  currentInaccuracy,
  currentRecoil,
  recoverWeapon,
  shotDirection,
  startReload,
  traceBullet,
  tryFire,
  updateReload,
  viewForward,
  type BulletTarget,
  type WeaponRuntime,
} from '../weapons/Ballistics';
import { sidearmFor, WEAPONS, type WeaponId } from '../weapons/WeaponDefs';

export type MatchMode = 'duel' | 'training';
export type RoundPhase = 'freeze' | 'live' | 'round_end' | 'match_over';

export interface PoseSample {
  tick: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  duckAmount: number;
}

export interface SimPlayer {
  id: number;
  name: string;
  team: TeamIndex;
  isBot: boolean;
  alive: boolean;
  hp: number;
  armor: boolean;
  kills: number;
  deaths: number;
  move: PlayerMoveState;
  preferredPrimary: WeaponId;
  slots: { 1: WeaponId; 2: WeaponId; 3: WeaponId };
  weapons: { 1: WeaponRuntime; 2: WeaponRuntime; 3: WeaponRuntime };
  activeSlot: 1 | 2 | 3;
  lastSlot: 1 | 2 | 3;
  attack2Held: boolean;
  reloadHeld: boolean;
  emptyAutoReloadAt: number;
  respawnAt: number;
  trainingSpawn: { x: number; y: number; z: number; yaw: number } | null;
  hitboxes: PosedCapsule[];
  rewindHitboxes: PosedCapsule[];
  poseHistory: PoseSample[];
  lastCmd: UserCmd;
  lastProcessedTick: number;
  lastViewTick: number;
  lastMoveEvents: MoveEvents;
}

export interface ShotImpactWire {
  point: [number, number, number];
  normal: [number, number, number];
  material: MaterialId;
  kind: 'entry' | 'exit';
}

export interface ShotEvent {
  type: 'shot';
  tick: number;
  shooterId: number;
  weaponId: WeaponId;
  origin: [number, number, number];
  end: [number, number, number];
  impacts: ShotImpactWire[];
  hit: {
    targetId: number;
    group: HitGroup;
    damage: number;
    wallsPenetrated: number;
    killed: boolean;
  } | null;
}

export interface KillEvent {
  type: 'kill';
  tick: number;
  attackerId: number;
  attackerName: string;
  victimId: number;
  victimName: string;
  weaponId: WeaponId;
  headshot: boolean;
  penetrated: number;
}

export interface RoundBannerEvent {
  type: 'banner';
  tick: number;
  title: string;
  subtitle: string;
  winnerTeam: TeamIndex | null;
}

export type SimEvent = ShotEvent | KillEvent | RoundBannerEvent;

export interface MatchSimOptions {
  mode: MatchMode;
  map: MapData;
  world: CollisionWorld;
  format?: MatchFormat;
}

const _origin = new Vector3();
const _dir = new Vector3();
const _fwdA = new Vector3();
const _fwdB = new Vector3();

/**
 * Pure, deterministic 128-tick match & combat simulation shared by:
 * - Local VS Bot (MR12 + MR3 OT)
 * - Local Training Range (multi-bot range + spray & wallbang lab)
 * - Online Authoritative Server Rooms
 */
export class MatchSim {
  readonly mode: MatchMode;
  readonly map: MapData;
  readonly world: CollisionWorld;
  readonly nav: NavGrid;
  readonly format: MatchFormat;
  readonly players = new Map<number, SimPlayer>();
  readonly bots = new Map<number, BotBrain>();
  score: MatchScore;
  phase: RoundPhase = 'freeze';
  tick = 0;
  simTime = 0;
  phaseEndTime = 0;
  roundSeed = 1337;
  lastRoundWinner: TeamIndex | null = null;
  lastRoundInfo: RoundResultInfo | null = null;

  private nextPlayerId = 1;
  private roundDamage: [number, number] = [0, 0];
  private firstDamage: TeamIndex | null = null;
  private teamSpawnCursor: [number, number] = [0, 0];
  private pendingEvents: SimEvent[] = [];

  constructor(opts: MatchSimOptions) {
    this.mode = opts.mode;
    this.map = opts.map;
    this.world = opts.world;
    this.format = opts.format ?? DEFAULT_FORMAT;
    this.score = new MatchScore(this.format);
    this.nav = new NavGrid(
      this.world,
      this.map.bounds.min[0],
      this.map.bounds.max[0],
      this.map.bounds.min[2],
      this.map.bounds.max[2],
      0.4,
    );
    if (this.mode === 'training') {
      this.phase = 'live';
      this.phaseEndTime = 1e9;
    } else {
      this.phase = 'freeze';
      this.phaseEndTime = this.format.freezeTime;
    }
  }

  /** Remaining seconds in the current phase (`0` in training). */
  get phaseRemainingSec(): number {
    if (this.mode === 'training') return 0;
    return Math.max(0, this.phaseEndTime - this.simTime);
  }

  addPlayer(opts: {
    name: string;
    team: TeamIndex;
    isBot?: boolean;
    difficulty?: BotDifficulty;
    behavior?: BotBehavior;
    primary?: WeaponId;
    trainingSpawn?: { x: number; y: number; z: number; yaw: number };
  }): SimPlayer {
    const id = this.nextPlayerId++;
    const side = this.score.sideOf(opts.team);
    const spawn = opts.trainingSpawn ?? this.pickSpawn(side, opts.team);
    const primary: WeaponId = opts.primary && WEAPONS[opts.primary].pickable ? opts.primary : 'ak47';
    const secondary = sidearmFor(side);
    const p: SimPlayer = {
      id,
      name: opts.name,
      team: opts.team,
      isBot: Boolean(opts.isBot),
      alive: true,
      hp: 100,
      armor: true,
      kills: 0,
      deaths: 0,
      move: createMoveState(spawn.x, spawn.y, spawn.z, spawn.yaw),
      preferredPrimary: primary,
      slots: { 1: primary, 2: secondary, 3: 'knife' },
      weapons: {
        1: createWeaponRuntime(WEAPONS[primary], this.simTime),
        2: createWeaponRuntime(WEAPONS[secondary], this.simTime),
        3: createWeaponRuntime(WEAPONS.knife, this.simTime),
      },
      activeSlot: 1,
      lastSlot: 2,
      attack2Held: false,
      reloadHeld: false,
      emptyAutoReloadAt: 0,
      respawnAt: 0,
      trainingSpawn: opts.trainingSpawn ?? null,
      hitboxes: createHitboxSet(),
      rewindHitboxes: createHitboxSet(),
      poseHistory: [],
      lastCmd: { tick: 0, buttons: 0, yaw: spawn.yaw, pitch: 0, weaponSlot: 0 },
      lastProcessedTick: 0,
      lastViewTick: 0,
      lastMoveEvents: { jumped: false, landed: false, landSpeed: 0, footstep: false },
    };
    poseHitboxes(p.hitboxes, {
      x: p.move.x,
      y: p.move.y,
      z: p.move.z,
      yaw: p.move.yaw,
      pitch: p.move.pitch,
      duckAmount: p.move.duckAmount,
    });
    this.players.set(id, p);
    if (p.isBot) {
      const brain = new BotBrain(id, opts.difficulty ?? 'challenging', opts.behavior ?? 'combat');
      brain.resetForRound(spawn.x, spawn.z);
      this.bots.set(id, brain);
    }
    return p;
  }

  removePlayer(id: number): void {
    this.players.delete(id);
    this.bots.delete(id);
  }

  /** Populates the 5 training-range targets across open, strafing, wood, glass, and drywall lanes. */
  populateTrainingTargets(): void {
    // 1. Open close-mid headshot & spray dummy (8 m ahead of side-0 spawn)
    this.addPlayer({
      name: 'Target · Open 10m',
      team: 1,
      isBot: true,
      behavior: 'dummy_static',
      primary: 'm4a1',
      trainingSpawn: { x: -0.6, y: 0, z: 9.8, yaw: Math.PI },
    });
    // 2. Strafing counter-strafe tracking bot
    this.addPlayer({
      name: 'Target · Strafe',
      team: 1,
      isBot: true,
      behavior: 'dummy_strafe',
      primary: 'ak47',
      trainingSpawn: { x: -6.2, y: 0, z: 10.2, yaw: Math.PI },
    });
    // 3. Behind 4 cm Wood fence (x=4, z=10.5) — demonstrates easy wallbang with all weapons
    this.addPlayer({
      name: 'Target · Wood Cover',
      team: 1,
      isBot: true,
      behavior: 'dummy_static',
      primary: 'mp5sd',
      trainingSpawn: { x: 4.0, y: 0, z: 9.3, yaw: Math.PI },
    });
    // 4. Behind Glass window & 10 cm Drywall partition (x=-3.8 / -5.2, z=4.0)
    this.addPlayer({
      name: 'Target · Glass/Drywall',
      team: 1,
      isBot: true,
      behavior: 'dummy_static',
      primary: 'usp',
      trainingSpawn: { x: -3.8, y: 0, z: 2.6, yaw: Math.PI },
    });
    // 5. Long-range sniper / tap-fire target across mid
    this.addPlayer({
      name: 'Target · Long 30m',
      team: 1,
      isBot: true,
      behavior: 'dummy_strafe',
      primary: 'awm',
      trainingSpawn: { x: 2.6, y: 0, z: -10.5, yaw: Math.PI },
    });
  }

  /** Resets scores and begins Round 1 in duel mode. */
  restartMatch(): void {
    this.score = new MatchScore(this.format);
    for (const p of this.players.values()) {
      p.kills = 0;
      p.deaths = 0;
    }
    this.startRound();
  }

  startRound(replayBanner?: string): void {
    if (this.mode === 'training') return;
    this.roundSeed = hashSeed(this.score.round * 7919, this.tick + 17);
    this.roundDamage = [0, 0];
    this.firstDamage = null;
    this.teamSpawnCursor = [0, 0];
    this.phase = 'freeze';
    this.phaseEndTime = this.simTime + this.format.freezeTime;

    for (const p of this.players.values()) {
      const bot = this.bots.get(p.id);
      if (bot && bot.behavior === 'combat') {
        p.preferredPrimary = bot.pickRoundWeapon(this.score.round);
      }
      const side = this.score.sideOf(p.team);
      const sp = this.pickSpawn(side, p.team);
      this.respawnPlayerAt(p, sp.x, sp.y, sp.z, sp.yaw, side);
      bot?.resetForRound(sp.x, sp.z);
    }

    const otTag = this.score.overtime > 0 ? `OT ${this.score.overtime} · ` : '';
    this.pendingEvents.push({
      type: 'banner',
      tick: this.tick,
      title: replayBanner ?? `${otTag}ROUND ${this.score.round}`,
      subtitle: `Pick your weapon · First to ${this.score.winsNeeded}`,
      winnerTeam: null,
    });
  }

  /** Equips or queues a player's round primary weapon (`PICKABLE_WEAPONS`). */
  pickWeapon(playerId: number, weaponId: WeaponId): boolean {
    const p = this.players.get(playerId);
    const def = WEAPONS[weaponId];
    if (!p || !def || !def.pickable) return false;
    p.preferredPrimary = weaponId;
    const canEquipNow =
      this.mode === 'training' ||
      this.phase === 'freeze' ||
      (this.phase === 'live' && this.simTime - (this.phaseEndTime - this.format.roundTime) < 6);
    if (canEquipNow && p.alive) {
      p.slots[1] = weaponId;
      p.weapons[1] = createWeaponRuntime(def, this.simTime);
      if (p.activeSlot !== 1) p.lastSlot = p.activeSlot;
      p.activeSlot = 1;
    }
    return true;
  }

  /** Equips a sidearm (`usp` or `glock`) into slot 2 and switches to it during training or freeze time. */
  setSidearm(playerId: number, weaponId: 'usp' | 'glock'): boolean {
    const p = this.players.get(playerId);
    const def = WEAPONS[weaponId];
    if (!p || !def || def.slot !== 'secondary') return false;
    p.slots[2] = weaponId;
    p.weapons[2] = createWeaponRuntime(def, this.simTime);
    if (p.activeSlot !== 2) p.lastSlot = p.activeSlot;
    p.activeSlot = 2;
    return true;
  }

  activeWeaponId(p: SimPlayer): WeaponId {
    return p.slots[p.activeSlot];
  }

  activeRuntime(p: SimPlayer): WeaponRuntime {
    return p.weapons[p.activeSlot];
  }

  /** Advances the simulation by one 128 Hz tick using `cmdsByPlayer` for human players. */
  step(cmdsByPlayer: ReadonlyMap<number, UserCmd>): SimEvent[] {
    this.tick++;
    this.simTime = this.tick * TICK_DT;
    this.pendingEvents = [];

    if (this.mode === 'duel') {
      this.updateDuelPhase();
    }

    const frozen = this.mode === 'duel' && this.phase === 'freeze';
    const combatLocked = this.mode === 'duel' && (this.phase === 'freeze' || this.phase === 'match_over');

    // 1. Generate bot commands & step movement + weapon recovery for all alive players
    for (const p of this.players.values()) {
      if (!p.alive) {
        p.lastMoveEvents = { jumped: false, landed: false, landSpeed: 0, footstep: false };
        if (this.mode === 'training' && p.respawnAt > 0 && this.simTime >= p.respawnAt) {
          const side = this.score.sideOf(p.team);
          const sp = p.trainingSpawn ?? this.pickSpawn(side, p.team);
          this.respawnPlayerAt(p, sp.x, sp.y, sp.z, sp.yaw, side);
          this.bots.get(p.id)?.resetForRound(sp.x, sp.z);
        }
        continue;
      }

      let cmd: UserCmd;
      const bot = this.bots.get(p.id);
      if (bot) {
        const enemies = this.aliveEnemiesOf(p.team);
        cmd = bot.think(
          this.tick,
          this.simTime,
          TICK_DT,
          p.move,
          this.activeWeaponId(p),
          this.activeRuntime(p),
          p.activeSlot,
          enemies,
          this.world,
          this.nav,
          frozen,
        );
        p.lastCmd = cmd;
      } else {
        const incoming = cmdsByPlayer.get(p.id);
        if (incoming) {
          cmd = incoming;
          p.lastCmd = incoming;
          p.lastProcessedTick = incoming.tick;
          p.lastViewTick = incoming.viewTick ?? 0;
        } else {
          cmd = p.lastCmd;
        }
      }

      this.applySlotSwitch(p, cmd.weaponSlot);

      const wId = this.activeWeaponId(p);
      const def = WEAPONS[wId];
      const rt = this.activeRuntime(p);

      // Movement speed accounts for active weapon & sniper scope
      const maxSpeedUnits =
        def.scope && rt.scopeLevel > 0 && def.scopedMoveSpeedUnits ? def.scopedMoveSpeedUnits : def.moveSpeedUnits;

      p.lastMoveEvents = playerMove(p.move, cmd, this.world, TICK_DT, { maxSpeedUnits, frozen });

      if (p.move.y < this.map.bounds.min[1] - 4) {
        const side = this.score.sideOf(p.team);
        const sp = p.trainingSpawn ?? this.pickSpawn(side, p.team);
        p.move = createMoveState(sp.x, sp.y, sp.z, sp.yaw);
        p.poseHistory.length = 0;
      }

      poseHitboxes(p.hitboxes, {
        x: p.move.x,
        y: p.move.y,
        z: p.move.z,
        yaw: p.move.yaw,
        pitch: p.move.pitch,
        duckAmount: p.move.duckAmount,
      });
      p.poseHistory.push({
        tick: this.tick,
        x: p.move.x,
        y: p.move.y,
        z: p.move.z,
        yaw: p.move.yaw,
        pitch: p.move.pitch,
        duckAmount: p.move.duckAmount,
      });
      if (p.poseHistory.length > 64) p.poseHistory.shift();

      recoverWeapon(def, rt, this.simTime, TICK_DT);
      if (updateReload(def, rt, this.simTime) && this.mode === 'training') {
        rt.reserve = def.reserveAmmo;
      }

      // Scope toggle (Attack2 edge)
      const atk2 = (cmd.buttons & Buttons.Attack2) !== 0;
      if (atk2 && !p.attack2Held && def.scope && rt.reloadEnd === 0 && this.simTime >= rt.drawEnd) {
        rt.scopeLevel = (rt.scopeLevel + 1) % (def.scope.fovs.length + 1);
      }
      p.attack2Held = atk2;

      // Manual & empty-mag auto reload
      const rld = (cmd.buttons & Buttons.Reload) !== 0;
      if (rld && !p.reloadHeld && def.slot !== 'melee') {
        if (startReload(def, rt, this.simTime)) rt.scopeLevel = 0;
      }
      p.reloadHeld = rld;

      if (def.slot !== 'melee' && rt.ammo === 0 && rt.reserve > 0 && rt.reloadEnd === 0) {
        if (p.emptyAutoReloadAt === 0) p.emptyAutoReloadAt = this.simTime + 0.22;
        else if (this.simTime >= p.emptyAutoReloadAt && (cmd.buttons & Buttons.Attack) === 0) {
          if (startReload(def, rt, this.simTime)) rt.scopeLevel = 0;
          p.emptyAutoReloadAt = 0;
        }
      } else {
        p.emptyAutoReloadAt = 0;
      }
    }

    // 1b. Resolve firing after all players have moved & recorded poseHistory for this tick
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const wId = this.activeWeaponId(p);
      const def = WEAPONS[wId];
      const rt = this.activeRuntime(p);
      const trigger = !combatLocked && (p.lastCmd.buttons & Buttons.Attack) !== 0;
      const fireState = tryFire(def, rt, this.simTime, trigger);
      if (fireState === 'ok') {
        if (def.slot === 'melee') {
          // Knife never runs out of ammo
          rt.ammo = 1;
          this.fireMelee(p, def.damage);
        } else {
          applyShotSlowdown(p.move, def);
          this.fireBullet(p, wId);
          if (def.scope && !def.automatic) {
            rt.scopeLevel = 0; // AWM bolt cycle unscopes
          }
        }
      }
    }

    // 2. Check round win condition in live duel
    if (this.mode === 'duel' && this.phase === 'live') {
      this.checkLiveRoundOutcome();
    }

    return this.pendingEvents;
  }

  private applySlotSwitch(p: SimPlayer, slotReq: number): void {
    let target: 1 | 2 | 3 | null = null;
    if (slotReq === 1 || slotReq === 2 || slotReq === 3) target = slotReq;
    else if (slotReq === 4) target = p.lastSlot;
    if (!target || target === p.activeSlot) return;

    const prevRt = this.activeRuntime(p);
    prevRt.reloadEnd = 0;
    prevRt.scopeLevel = 0;
    prevRt.triggerLatched = true;

    p.lastSlot = p.activeSlot;
    p.activeSlot = target;
    const nextDef = WEAPONS[this.activeWeaponId(p)];
    const nextRt = this.activeRuntime(p);
    nextRt.reloadEnd = 0;
    nextRt.scopeLevel = 0;
    nextRt.sprayIndex = 0;
    nextRt.drawEnd = this.simTime + nextDef.drawTime;
    nextRt.triggerLatched = true;
  }

  /**
   * Returns `target.hitboxes` posed at `shooter.lastViewTick` (clamped to MAX_REWIND_TICKS = 250 ms)
   * when lag compensation is active, or `target.hitboxes` at `this.tick` for local/bot shots.
   */
  private getTargetHitboxes(shooter: SimPlayer, target: SimPlayer): PosedCapsule[] {
    if (shooter.isBot || shooter.lastViewTick <= 0 || target.poseHistory.length === 0) {
      return target.hitboxes;
    }
    const minTick = Math.max(1, this.tick - MAX_REWIND_TICKS);
    const desiredTick = Math.max(minTick, Math.min(this.tick, shooter.lastViewTick));
    if (desiredTick >= this.tick) return target.hitboxes;

    const hist = target.poseHistory;
    let chosen = hist[hist.length - 1];
    for (let i = hist.length - 1; i >= 0; i--) {
      if (hist[i].tick <= desiredTick) {
        if (i + 1 < hist.length && hist[i + 1].tick > hist[i].tick) {
          const a = hist[i];
          const b = hist[i + 1];
          const t = Math.max(0, Math.min(1, (desiredTick - a.tick) / (b.tick - a.tick)));
          poseHitboxes(target.rewindHitboxes, {
            x: a.x + (b.x - a.x) * t,
            y: a.y + (b.y - a.y) * t,
            z: a.z + (b.z - a.z) * t,
            yaw: a.yaw + (b.yaw - a.yaw) * t,
            pitch: a.pitch + (b.pitch - a.pitch) * t,
            duckAmount: a.duckAmount + (b.duckAmount - a.duckAmount) * t,
          });
          return target.rewindHitboxes;
        }
        chosen = hist[i];
        break;
      }
      chosen = hist[i];
    }
    poseHitboxes(target.rewindHitboxes, chosen);
    return target.rewindHitboxes;
  }

  private fireBullet(shooter: SimPlayer, weaponId: WeaponId): void {
    const def = WEAPONS[weaponId];
    const rt = this.activeRuntime(shooter);
    const recoil = currentRecoil(def, rt);
    const inacc = currentInaccuracy(def, rt, shooter.move);
    const seed = hashSeed(shooter.id * 131071 + this.roundSeed, rt.shotCounter);

    _origin.set(shooter.move.x, shooter.move.y + eyeHeight(shooter.move), shooter.move.z);
    shotDirection(_dir, shooter.move.yaw, shooter.move.pitch, recoil, inacc, seed);

    const targets: BulletTarget[] = [];
    for (const other of this.players.values()) {
      if (!other.alive || other.id === shooter.id || other.team === shooter.team) continue;
      targets.push({ id: other.id, hitboxes: this.getTargetHitboxes(shooter, other), armored: other.armor });
    }

    const res = traceBullet(this.world, _origin, _dir, def, targets);
    advanceRecoil(def, rt);

    let killed = false;
    if (res.hit) {
      const victim = this.players.get(res.hit.targetId);
      if (victim && victim.alive) {
        killed = this.applyDamage(shooter, victim, weaponId, res.hit.damage, res.hit.group === HitGroup.Head, res.hit.wallsPenetrated);
      }
    }

    this.pendingEvents.push({
      type: 'shot',
      tick: this.tick,
      shooterId: shooter.id,
      weaponId,
      origin: [_origin.x, _origin.y, _origin.z],
      end: [res.end.x, res.end.y, res.end.z],
      impacts: res.impacts.map((im) => ({
        point: [im.point.x, im.point.y, im.point.z],
        normal: [im.normal.x, im.normal.y, im.normal.z],
        material: im.material,
        kind: im.kind,
      })),
      hit: res.hit
        ? {
            targetId: res.hit.targetId,
            group: res.hit.group,
            damage: res.hit.damage,
            wallsPenetrated: res.hit.wallsPenetrated,
            killed,
          }
        : null,
    });
  }

  private fireMelee(shooter: SimPlayer, baseDamage: number): void {
    const def = WEAPONS.knife;
    _origin.set(shooter.move.x, shooter.move.y + eyeHeight(shooter.move), shooter.move.z);
    viewForward(_dir, shooter.move.yaw, shooter.move.pitch);

    const wallHit = this.world.raycastFirst(_origin, _dir, def.maxRange);
    const maxDist = wallHit ? wallHit.distance : def.maxRange;

    let bestVictim: SimPlayer | null = null;
    let bestDist = maxDist;
    let bestGroup = HitGroup.Chest;

    for (const other of this.players.values()) {
      if (!other.alive || other.id === shooter.id || other.team === shooter.team) continue;
      const h = raycastHitboxes(_origin, _dir, this.getTargetHitboxes(shooter, other), bestDist);
      if (h) {
        bestDist = h.distance;
        bestVictim = other;
        bestGroup = h.group;
      }
    }

    const end = _origin.clone().addScaledVector(_dir, bestVictim ? bestDist : maxDist);
    let hitInfo: ShotEvent['hit'] = null;
    const impacts: ShotImpactWire[] = [];

    if (bestVictim) {
      viewForward(_fwdA, shooter.move.yaw, 0);
      viewForward(_fwdB, bestVictim.move.yaw, 0);
      const backstab = _fwdA.dot(_fwdB) > 0.55;
      const dmg = backstab ? 100 : baseDamage;
      const killed = this.applyDamage(shooter, bestVictim, 'knife', dmg, false, 0);
      hitInfo = { targetId: bestVictim.id, group: bestGroup, damage: dmg, wallsPenetrated: 0, killed };
    } else if (wallHit) {
      impacts.push({
        point: [wallHit.point.x, wallHit.point.y, wallHit.point.z],
        normal: [wallHit.normal.x, wallHit.normal.y, wallHit.normal.z],
        material: wallHit.material,
        kind: 'entry',
      });
    }

    this.pendingEvents.push({
      type: 'shot',
      tick: this.tick,
      shooterId: shooter.id,
      weaponId: 'knife',
      origin: [_origin.x, _origin.y, _origin.z],
      end: [end.x, end.y, end.z],
      impacts,
      hit: hitInfo,
    });
  }

  private applyDamage(
    attacker: SimPlayer,
    victim: SimPlayer,
    weaponId: WeaponId,
    rawDamage: number,
    headshot: boolean,
    wallsPenetrated: number,
  ): boolean {
    const dealt = Math.min(victim.hp, Math.max(1, rawDamage));
    victim.hp -= dealt;
    this.roundDamage[attacker.team] += dealt;
    if (this.firstDamage === null) this.firstDamage = attacker.team;

    // CS2-style moderate bullet tagging: brief ~14-20% dip capped at 22 stamina so players can still tuck to cover
    const tagKeep = weaponId === 'awm' || weaponId === 'deagle' ? 0.80 : weaponId === 'mp5sd' ? 0.89 : 0.85;
    victim.move.vx *= tagKeep;
    victim.move.vz *= tagKeep;
    if (victim.move.stamina < 22) {
      victim.move.stamina = Math.min(22, victim.move.stamina + 9);
    }

    if (victim.hp <= 0) {
      victim.hp = 0;
      victim.alive = false;
      attacker.kills++;
      victim.deaths++;
      if (this.mode === 'training') {
        victim.respawnAt = this.simTime + 1.4;
      }
      this.pendingEvents.push({
        type: 'kill',
        tick: this.tick,
        attackerId: attacker.id,
        attackerName: attacker.name,
        victimId: victim.id,
        victimName: victim.name,
        weaponId,
        headshot,
        penetrated: wallsPenetrated,
      });
      return true;
    }
    return false;
  }

  private updateDuelPhase(): void {
    if (this.phase === 'freeze' && this.simTime >= this.phaseEndTime) {
      this.phase = 'live';
      this.phaseEndTime = this.simTime + this.format.roundTime;
    } else if (this.phase === 'round_end' && this.simTime >= this.phaseEndTime) {
      this.startRound();
    } else if (this.phase === 'match_over' && this.simTime >= this.phaseEndTime) {
      this.restartMatch();
    }
  }

  private checkLiveRoundOutcome(): void {
    let team0Total = 0;
    let team1Total = 0;
    let alive0 = 0;
    let alive1 = 0;
    let hp0 = 0;
    let hp1 = 0;
    for (const p of this.players.values()) {
      if (p.team === 0) {
        team0Total++;
        if (p.alive) {
          alive0++;
          hp0 += p.hp;
        }
      } else {
        team1Total++;
        if (p.alive) {
          alive1++;
          hp1 += p.hp;
        }
      }
    }
    if (team0Total === 0 || team1Total === 0) return;

    if (alive0 === 0 || alive1 === 0) {
      const winner: TeamIndex = alive0 > 0 ? 0 : 1;
      this.finishRound(winner, 'Elimination');
      return;
    }

    if (this.simTime >= this.phaseEndTime) {
      const winner = decideTimeout({
        alive: [alive0, alive1],
        hp: [hp0, hp1],
        damage: this.roundDamage,
        firstDamage: this.firstDamage,
      });
      if (winner === null) {
        this.startRound('ROUND REPLAYED · 0 DAMAGE');
      } else {
        this.finishRound(winner, 'Time expired');
      }
    }
  }

  private finishRound(winner: TeamIndex, reason: string): void {
    const info = this.score.recordRound(winner);
    this.lastRoundWinner = winner;
    this.lastRoundInfo = info;
    if (info.matchOver) {
      this.phase = 'match_over';
      this.phaseEndTime = this.simTime + 7.0;
      this.pendingEvents.push({
        type: 'banner',
        tick: this.tick,
        title: `TEAM ${winner === 0 ? 'ALPHA' : 'BRAVO'} WINS ${this.score.score[0]}–${this.score.score[1]}`,
        subtitle: `${reason} · Rematch starting…`,
        winnerTeam: winner,
      });
    } else {
      this.phase = 'round_end';
      this.phaseEndTime = this.simTime + this.format.roundEndTime;
      const extra = info.overtimeStarted
        ? ' · OVERTIME!'
        : info.sidesSwitched
          ? ' · Switching sides'
          : '';
      this.pendingEvents.push({
        type: 'banner',
        tick: this.tick,
        title: `ROUND WON · ${this.score.score[0]}–${this.score.score[1]}`,
        subtitle: `${reason}${extra}`,
        winnerTeam: winner,
      });
    }
  }

  private respawnPlayerAt(p: SimPlayer, x: number, y: number, z: number, yaw: number, side: 0 | 1): void {
    p.alive = true;
    p.hp = 100;
    p.armor = true;
    p.respawnAt = 0;
    p.move = createMoveState(x, y, z, yaw);
    const primary = p.preferredPrimary;
    const secondary = sidearmFor(side);
    p.slots = { 1: primary, 2: secondary, 3: 'knife' };
    p.weapons = {
      1: createWeaponRuntime(WEAPONS[primary], this.simTime),
      2: createWeaponRuntime(WEAPONS[secondary], this.simTime),
      3: createWeaponRuntime(WEAPONS.knife, this.simTime),
    };
    p.activeSlot = 1;
    p.lastSlot = 2;
    p.attack2Held = false;
    p.reloadHeld = false;
    p.emptyAutoReloadAt = 0;
    p.poseHistory.length = 0;
    p.lastViewTick = 0;
    p.lastCmd = { tick: p.lastProcessedTick, buttons: 0, yaw, pitch: 0, weaponSlot: 0 };
    poseHitboxes(p.hitboxes, { x, y, z, yaw, pitch: 0, duckAmount: 0 });
  }

  private pickSpawn(side: 0 | 1, team: TeamIndex): { x: number; y: number; z: number; yaw: number } {
    const matching = this.map.spawns.filter((s) => s.side === side);
    const list = matching.length > 0 ? matching : this.map.spawns;
    const idx = this.teamSpawnCursor[team]++ % list.length;
    return list[idx];
  }

  private aliveEnemiesOf(team: TeamIndex): { id: number; move: PlayerMoveState; hp: number }[] {
    const out: { id: number; move: PlayerMoveState; hp: number }[] = [];
    for (const p of this.players.values()) {
      if (p.alive && p.team !== team) out.push({ id: p.id, move: p.move, hp: p.hp });
    }
    return out;
  }
}
