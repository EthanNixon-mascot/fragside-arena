import * as THREE from 'three';
import {
  applyShotSlowdown,
  Buttons,
  createMoveState,
  createWeaponRuntime,
  currentInaccuracy,
  DEG2RAD,
  eyeHeight,
  horizontalSpeedUnits,
  MatchSim,
  playerMove,
  samplePattern,
  sidearmFor,
  TICK_DT,
  TICK_MS,
  WEAPONS,
  type BotDifficulty,
  type CollisionWorld,
  type MapData,
  type MatchMode,
  type MoveEvents,
  type PlayerMoveState,
  type RoundPhase,
  type SimEvent,
  type SnapshotMsg,
  type SnapshotPlayer,
  type TeamIndex,
  type UserCmd,
  type WeaponId,
} from '@fragside/shared';
import type { SoundFX } from '../audio/SoundFX';
import type { Input } from '../input/Input';
import { NetClient } from '../net/NetClient';
import { CombatFX } from '../render/CombatFX';
import { OperatorMesh } from '../render/OperatorMesh';
import { ViewmodelRig } from '../render/ViewmodelRig';
import type { Settings } from '../settings/Settings';
import type { Hud, HudFrameState, HudPlayerRow } from '../ui/Hud';

export type SessionConfig =
  | { kind: 'bot'; difficulty: BotDifficulty; name: string; primary: WeaponId }
  | { kind: 'training'; name: string; primary: WeaponId }
  | { kind: 'online'; room: string; name: string; primary: WeaponId };

interface HistoryEntry {
  cmd: UserCmd;
  x: number;
  y: number;
  z: number;
  maxSpeedUnits: number;
  frozen: boolean;
}

interface RemoteSample {
  tick: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  pitch: number;
  duck: number;
  alive: boolean;
  weaponId: WeaponId;
}

interface RemoteActor {
  id: number;
  team: TeamIndex;
  samples: RemoteSample[];
  operator: OperatorMesh;
}

const INTERP_TICKS = 8;
const MAX_PITCH = 89 * DEG2RAD;
const BOT_NAMES: Record<BotDifficulty, string> = {
  easy: '[BOT] Rook',
  challenging: '[BOT] Kestrel',
  hard: '[BOT] Viper',
};

const _muzzle = new THREE.Vector3();
const _end = new THREE.Vector3();

/**
 * Active 128-tick gameplay session powering:
 * - VS Bot (local 1v1 MR12 + MR3 OT duel)
 * - Training Range (5 target bots across open/strafe/wallbang lanes + spray lab)
 * - Online 1v1 Duel (authoritative server with client prediction, reconciliation, and remote interpolation)
 */
export class GameSession {
  readonly camera: THREE.PerspectiveCamera;
  readonly viewmodel = new ViewmodelRig();
  private readonly fx: CombatFX;
  private readonly operatorsRoot = new THREE.Group();

  // Local MatchSim (used in 'bot' and 'training')
  private localSim: MatchSim | null = null;
  // Network client (used in 'online')
  private net: NetClient | null = null;
  private readonly remotes = new Map<number, RemoteActor>();
  private readonly localOperators = new Map<number, OperatorMesh>();

  private myId = 1;
  private myTeam: TeamIndex = 0;
  private state: PlayerMoveState;
  private readonly prev = new THREE.Vector3();
  private readonly cur = new THREE.Vector3();
  private prevEye = 0;
  private curEye = 0;
  private yaw = 0;
  private pitch = 0;
  private acc = 0;
  private tick = 0;
  private spawned = false;
  private readonly stepCmds = new Map<number, UserCmd>();
  private readonly history = new Map<number, HistoryEntry>();

  // Online replicated match/player state
  private onlinePhase: RoundPhase = 'freeze';
  private onlineRound = 1;
  private onlineOvertime = 0;
  private onlineScore: [number, number] = [0, 0];
  private onlineTimeLeft = 5;
  private onlineAlive = true;
  private onlineHp = 100;
  private onlineWeaponId: WeaponId = 'ak47';
  private onlineSlot: 1 | 2 | 3 = 1;
  private onlinePrimary: WeaponId = 'ak47';
  private onlineSecondary: WeaponId = 'usp';
  private onlineAmmo = 30;
  private onlineReserve = 90;
  private onlineScopeLevel = 0;
  private onlineSprayIndex = 0;
  private onlineReloading = false;
  private onlineReloadStartAt = 0;
  private onlineDrawStartAt = 0;
  private onlinePlayers: SnapshotPlayer[] = [];
  private lastSnapTick = 0;
  private lastSnapRecv = 0;
  private predError = 0;
  private statusLabel = '';
  private pendingSlotReq = 0;

  // Weighted camera springs (landing knee-bend dip, jump kick, aim recoil punch, concussive shot kick, strafe roll)
  private landDip = 0;
  private landDipVel = 0;
  private jumpKick = 0;
  private punchPitchDeg = 0;
  private punchYawDeg = 0;
  private shotPitchImpulseDeg = 0;
  private shotPitchVel = 0;
  private shotYawImpulseDeg = 0;
  private shotYawVel = 0;
  private shotEyeDip = 0;
  private shotEyeDipVel = 0;
  private shotRollImpulse = 0;
  private shotFovKick = 0;
  private strafeRoll = 0;
  private onlinePredNextFireAt = 0;
  private onlinePredLatched = false;
  private currentPrimary: WeaponId;

  onDisconnect: ((reason: string) => void) | null = null;

  constructor(
    readonly cfg: SessionConfig,
    private readonly scene: THREE.Scene,
    private readonly map: MapData,
    private readonly world: CollisionWorld,
    private readonly input: Input,
    private readonly settings: Settings,
    private readonly hud: Hud,
    private readonly sfx: SoundFX,
  ) {
    this.currentPrimary = cfg.primary;
    this.camera = new THREE.PerspectiveCamera(settings.fov, innerWidth / innerHeight, 0.03, 1200);
    const sp0 = map.spawns[0];
    this.state = createMoveState(sp0.x, sp0.y, sp0.z, sp0.yaw);
    this.yaw = sp0.yaw;
    this.fx = new CombatFX(scene);
    this.scene.add(this.operatorsRoot);

    if (cfg.kind === 'bot' || cfg.kind === 'training') {
      const mode: MatchMode = cfg.kind === 'training' ? 'training' : 'duel';
      const sim = (this.localSim = new MatchSim({ mode, map, world }));
      const me = sim.addPlayer({ name: cfg.name, team: 0, primary: cfg.primary });
      this.myId = me.id;
      this.myTeam = me.team;

      if (cfg.kind === 'bot') {
        const bot = sim.addPlayer({
          name: BOT_NAMES[cfg.difficulty],
          team: 1,
          isBot: true,
          difficulty: cfg.difficulty,
        });
        this.statusLabel = cfg.difficulty.toUpperCase();
        sim.startRound();
        this.ensureLocalOperator(bot.id, bot.team);
      } else {
        sim.populateTrainingTargets();
        this.statusLabel = 'TRAINING';
        for (const p of sim.players.values()) {
          if (p.id !== this.myId) this.ensureLocalOperator(p.id, p.team);
        }
        this.hud.showBanner('TRAINING RANGE', 'Press [B] anytime to switch weapons · Shoot wood, glass & drywall to test penetration');
      }

      const myPlayer = sim.players.get(this.myId)!;
      this.state = myPlayer.move;
      this.yaw = myPlayer.move.yaw;
      this.pitch = myPlayer.move.pitch;
      this.snapRenderState();
      this.spawned = true;
      this.viewmodel.setWeapon(sim.activeWeaponId(myPlayer));
    } else {
      this.statusLabel = `Connecting (${cfg.room})…`;
      this.onlinePrimary = cfg.primary;
      this.onlineWeaponId = cfg.primary;
      this.viewmodel.setWeapon(cfg.primary);
      this.snapRenderState();

      const net = (this.net = new NetClient());
      net.onWelcome = (w) => {
        this.myId = w.playerId;
        this.statusLabel = `Room ${w.roomId}`;
        net.sendWeaponPick(this.currentPrimary);
      };
      net.onSnapshot = (snap, t) => this.onSnapshot(snap, t);
      net.onEvents = (evs) => this.handleSimEvents(evs);
      net.onClose = (reason) => {
        this.statusLabel = `Disconnected: ${reason}`;
        this.onDisconnect?.(reason);
      };
      net.connect(cfg.name, cfg.room);
    }
  }

  get preferredPrimary(): WeaponId {
    return this.currentPrimary;
  }

  get matchMode(): MatchMode {
    return this.cfg.kind === 'training' ? 'training' : 'duel';
  }

  pickWeapon(weaponId: WeaponId): void {
    this.currentPrimary = weaponId;
    if (this.localSim) {
      this.localSim.pickWeapon(this.myId, weaponId);
      const me = this.localSim.players.get(this.myId);
      if (me) this.viewmodel.setWeapon(this.localSim.activeWeaponId(me));
    } else if (this.net) {
      this.net.sendWeaponPick(weaponId);
    }
  }

  /** Directly equips any primary, sidearm (`usp` / `glock`), or `knife` in local sessions. */
  forceEquipWeapon(weaponId: WeaponId): void {
    if (weaponId === 'usp' || weaponId === 'glock') {
      this.localSim?.setSidearm(this.myId, weaponId);
      this.pendingSlotReq = 2;
      this.viewmodel.setWeapon(weaponId);
    } else if (weaponId === 'knife') {
      this.pendingSlotReq = 3;
      this.viewmodel.setWeapon('knife');
    } else if (WEAPONS[weaponId]?.pickable) {
      this.pickWeapon(weaponId);
    }
  }

  dispose(): void {
    this.net?.disconnect();
    this.net = null;
    this.fx.dispose();
    this.scene.remove(this.operatorsRoot);
  }

  resize(w: number, h: number): void {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.viewmodel.resize(w, h);
  }

  renderViewmodel(renderer: THREE.WebGLRenderer): void {
    this.viewmodel.render(renderer);
  }

  frame(dt: number): void {
    const clampedDt = Math.min(dt, 0.1);
    this.sfx.volume = this.settings.masterVolume;

    // 1. Zero-latency mouse look (scaled by zoom sensitivity when scoped)
    const { dx, dy } = this.input.consumeMouse();
    const activeWep = this.getActiveWeaponId();
    const scopeLvl = this.getScopeLevel();
    const wDef = WEAPONS[activeWep];
    const targetFov =
      wDef.scope && scopeLvl > 0
        ? wDef.scope.fovs[Math.min(wDef.scope.fovs.length - 1, scopeLvl - 1)]
        : this.settings.fov;
    const zoomScale =
      scopeLvl > 0 ? this.settings.zoomSensitivity * (targetFov / this.settings.fov) : 1.0;
    const sensRad = this.settings.sensitivity * zoomScale * 0.022 * DEG2RAD;
    this.yaw -= dx * sensRad;
    this.pitch -= dy * sensRad * (this.settings.invertY ? -1 : 1);
    this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch));
    this.yaw = ((this.yaw + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    this.viewmodel.onMouseLook(dx, dy);

    // 2. Consume weapon-slot edge presses (1, 2, 3, Q)
    for (const edge of this.input.consumeEdges()) {
      if (edge === 'slot1') this.pendingSlotReq = 1;
      else if (edge === 'slot2') this.pendingSlotReq = 2;
      else if (edge === 'slot3') this.pendingSlotReq = 3;
      else if (edge === 'lastWeapon') this.pendingSlotReq = 4;
    }

    // 3. Step 128 Hz fixed simulation loop
    this.acc += Math.min(dt, 0.25);
    while (this.acc >= TICK_DT) {
      this.stepTick();
      this.acc -= TICK_DT;
    }

    // 4. Integrate weighted landing spring, jump kick, strafe roll, recoil aim punch, and concussive shot kick
    // Sub-step stiff springs at <= 1/240 s so behavior is identical at 500 FPS and completely stable during frame hitches.
    const springSteps = Math.max(1, Math.ceil(clampedDt * 240));
    const sh = clampedDt / springSteps;
    for (let i = 0; i < springSteps; i++) {
      this.landDipVel += (-210 * this.landDip - 26 * this.landDipVel) * sh;
      this.landDip += this.landDipVel * sh;
      this.shotPitchVel += (-340 * this.shotPitchImpulseDeg - 28 * this.shotPitchVel) * sh;
      this.shotPitchImpulseDeg = Math.max(
        -1.2,
        Math.min(5.4, this.shotPitchImpulseDeg + this.shotPitchVel * sh),
      );
      this.shotYawVel += (-360 * this.shotYawImpulseDeg - 30 * this.shotYawVel) * sh;
      this.shotYawImpulseDeg = Math.max(
        -2.2,
        Math.min(2.2, this.shotYawImpulseDeg + this.shotYawVel * sh),
      );
      this.shotEyeDipVel += (-320 * this.shotEyeDip - 26 * this.shotEyeDipVel) * sh;
      this.shotEyeDip = Math.max(-0.028, Math.min(0.010, this.shotEyeDip + this.shotEyeDipVel * sh));
    }
    if (Math.abs(this.landDip) < 1e-4 && Math.abs(this.landDipVel) < 1e-3) {
      this.landDip = 0;
      this.landDipVel = 0;
    }
    if (Math.abs(this.shotPitchImpulseDeg) < 1e-4 && Math.abs(this.shotPitchVel) < 1e-3) {
      this.shotPitchImpulseDeg = 0;
      this.shotPitchVel = 0;
    }
    if (Math.abs(this.shotYawImpulseDeg) < 1e-4 && Math.abs(this.shotYawVel) < 1e-3) {
      this.shotYawImpulseDeg = 0;
      this.shotYawVel = 0;
    }
    this.jumpKick *= Math.exp(-15 * clampedDt);
    this.shotRollImpulse *= Math.exp(-22 * clampedDt);
    this.shotFovKick *= Math.exp(-18 * clampedDt);

    const sprayIdx = this.getSprayIndex();
    const rec = samplePattern(wDef, sprayIdx);
    const punchAlpha = 1 - Math.exp(-32 * clampedDt);
    this.punchPitchDeg += (rec.pitch * wDef.recoil.viewKick - this.punchPitchDeg) * punchAlpha;
    this.punchYawDeg += (rec.yaw * wDef.recoil.viewKick - this.punchYawDeg) * punchAlpha;

    // Subtle lateral roll on strafe
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    const latSpeed = this.state.vx * rx + this.state.vz * rz;
    const targetRoll = -Math.max(-1, Math.min(1, latSpeed / 6)) * 0.012;
    this.strafeRoll += (targetRoll - this.strafeRoll) * (1 - Math.exp(-14 * clampedDt));

    // Smooth camera FOV + concussive micro-FOV compression kick on shot
    const desiredFov = Math.max(10, targetFov - this.shotFovKick);
    if (Math.abs(this.camera.fov - desiredFov) > 0.02) {
      this.camera.fov += (desiredFov - this.camera.fov) * (1 - Math.exp(-26 * clampedDt));
      this.camera.updateProjectionMatrix();
    } else if (this.camera.fov !== desiredFov) {
      this.camera.fov = desiredFov;
      this.camera.updateProjectionMatrix();
    }

    const alpha = this.acc / TICK_DT;
    this.camera.position.lerpVectors(this.prev, this.cur, alpha);
    const interpEye = this.prevEye + (this.curEye - this.prevEye) * alpha;
    this.camera.position.y += interpEye + this.landDip + this.shotEyeDip;

    const totalPitchPunchRad = (this.punchPitchDeg + this.shotPitchImpulseDeg) * DEG2RAD;
    const finalPitch = Math.max(
      -MAX_PITCH,
      Math.min(MAX_PITCH, this.pitch + totalPitchPunchRad + this.jumpKick + this.landDip * 0.16),
    );
    const finalYaw = this.yaw + (this.punchYawDeg + this.shotYawImpulseDeg) * DEG2RAD;
    this.camera.rotation.set(finalPitch, finalYaw, this.strafeRoll + this.shotRollImpulse, 'YXZ');

    // 5. Update 3D operators, viewmodel, tracers/impacts, and HUD
    this.updateActors(clampedDt);
    this.viewmodel.setWeapon(this.getActiveWeaponId());
    this.viewmodel.update(clampedDt, {
      speedUnits: horizontalSpeedUnits(this.state),
      grounded: this.state.grounded,
      landDip: this.landDip,
      drawFrac: this.getDrawFrac(),
      reloadFrac: this.getReloadFrac(),
      scoped: wDef.scope !== undefined && scopeLvl > 0,
      alive: this.isLocalAlive(),
    });
    this.fx.update(clampedDt);

    this.hud.frame(dt * 1000, this.buildHudState(wDef, rec));
  }

  // ---------- 128 Hz simulation tick ----------

  private stepTick(): void {
    const buttons = this.input.sampleButtons();
    if ((buttons & Buttons.Inspect) !== 0) this.viewmodel.onInspect();
    const slotReq = this.pendingSlotReq;
    this.pendingSlotReq = 0;

    if (this.localSim) {
      const me = this.localSim.players.get(this.myId)!;
      this.prev.set(me.move.x, me.move.y, me.move.z);
      this.prevEye = eyeHeight(me.move);

      const prevScope = this.localSim.activeRuntime(me).scopeLevel;
      const prevReload = this.localSim.activeRuntime(me).reloadEnd;

      const cmd: UserCmd = {
        tick: ++this.tick,
        buttons,
        yaw: this.yaw,
        pitch: this.pitch,
        weaponSlot: slotReq,
      };
      this.stepCmds.clear();
      this.stepCmds.set(this.myId, cmd);
      const events = this.localSim.step(this.stepCmds);

      // Sync yaw if a new round respawned us facing the opposite side
      if (this.localSim.phase === 'freeze' && this.localSim.phaseRemainingSec > this.localSim.format.freezeTime - 0.03) {
        this.yaw = me.move.yaw;
        this.pitch = 0;
        this.fx.clearDecals();
      }

      this.cur.set(me.move.x, me.move.y, me.move.z);
      this.curEye = eyeHeight(me.move);
      this.applyMoveEvents(me.lastMoveEvents);

      const nowRt = this.localSim.activeRuntime(me);
      if (nowRt.scopeLevel !== prevScope) this.sfx.playScope();
      if (prevReload === 0 && nowRt.reloadEnd > 0) this.sfx.playReload();

      this.handleSimEvents(events);
      return;
    }

    // Online predicted movement
    if (!this.spawned) return;
    const cmd: UserCmd = {
      tick: ++this.tick,
      buttons,
      yaw: this.yaw,
      pitch: this.pitch,
      weaponSlot: slotReq,
    };
    this.prev.copy(this.cur);
    this.prevEye = this.curEye;

    const wDef = WEAPONS[this.onlineWeaponId];
    const maxSpeedUnits =
      wDef.scope && this.onlineScopeLevel > 0 && wDef.scopedMoveSpeedUnits
        ? wDef.scopedMoveSpeedUnits
        : wDef.moveSpeedUnits;
    const frozen = this.onlinePhase === 'freeze' || !this.onlineAlive;

    const ev = playerMove(this.state, cmd, this.world, TICK_DT, { maxSpeedUnits, frozen });
    if (this.onlineAlive) this.applyMoveEvents(ev);

    // Client-side prediction of firing speed loss so shooting online feels weighted immediately
    const atkDown = (buttons & Buttons.Attack) !== 0;
    if (!atkDown) {
      this.onlinePredLatched = false;
    } else if (
      !frozen &&
      wDef.slot !== 'melee' &&
      !this.onlineReloading &&
      this.onlineAmmo > 0 &&
      (wDef.automatic || !this.onlinePredLatched)
    ) {
      const simNow = this.tick * TICK_DT;
      if (simNow >= this.onlinePredNextFireAt) {
        applyShotSlowdown(this.state, wDef);
        this.onlinePredLatched = true;
        this.onlinePredNextFireAt = simNow + 60 / wDef.rpm;
      }
    }

    this.cur.set(this.state.x, this.state.y, this.state.z);
    this.curEye = eyeHeight(this.state);

    if (this.net) {
      this.history.set(cmd.tick, {
        cmd,
        x: this.state.x,
        y: this.state.y,
        z: this.state.z,
        maxSpeedUnits,
        frozen,
      });
      if (this.history.size > 512) this.history.delete(this.history.keys().next().value!);
      this.net.sendCmd(cmd);
    }
  }

  private applyMoveEvents(ev: MoveEvents): void {
    if (ev.jumped) {
      this.jumpKick = Math.min(0.025, this.jumpKick + 0.013);
      this.sfx.playJump();
    }
    if (ev.landed && ev.landSpeed > 1.2) {
      this.landDipVel -= Math.min(2.7, ev.landSpeed * 0.30);
      this.sfx.playLand(ev.landSpeed);
    }
    if (ev.footstep) {
      this.sfx.playFootstep();
    }
  }

  private handleSimEvents(events: SimEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'shot') {
        const isMe = ev.shooterId === this.myId;
        const heavy = ev.weaponId === 'awm' || ev.weaponId === 'deagle';
        const suppressed = ev.weaponId === 'mp5sd' || ev.weaponId === 'usp';
        if (isMe) {
          this.viewmodel.onFire(ev.weaponId);
          this.viewmodel.getWorldMuzzle(this.camera, _muzzle);
          this.sfx.playShot(ev.weaponId, 0);
          if (ev.weaponId !== 'knife') {
            const cal =
              ev.weaponId === 'awm'
                ? 2.65
                : ev.weaponId === 'deagle'
                  ? 1.9
                  : ev.weaponId === 'ak47'
                    ? 1.35
                    : ev.weaponId === 'm4a1'
                      ? 1.12
                      : 0.88;
            this.shotPitchVel += 17 * cal;
            this.shotYawVel += (Math.random() - 0.5) * 8.5 * cal;
            this.shotEyeDipVel -= 0.13 * cal;
            this.shotRollImpulse = (Math.random() < 0.5 ? -1 : 1) * 0.0042 * cal;
            this.shotFovKick = Math.min(1.25, this.shotFovKick + 0.38 * cal);
          }
        } else {
          const op = this.localOperators.get(ev.shooterId) ?? this.remotes.get(ev.shooterId)?.operator;
          if (op) op.getWorldMuzzle(_muzzle);
          else _muzzle.set(ev.origin[0], ev.origin[1], ev.origin[2]);
          const dist = _muzzle.distanceTo(this.camera.position);
          this.sfx.playShot(ev.weaponId, dist);
        }

        _end.set(ev.end[0], ev.end[1], ev.end[2]);
        if (ev.weaponId !== 'knife') {
          this.fx.spawnTracer(_muzzle, _end, heavy);
          this.fx.flashMuzzleLight(_muzzle, suppressed, heavy);
        }
        if (ev.impacts.length > 0) {
          this.fx.spawnImpacts(ev.impacts);
        }
        if (ev.hit) {
          this.fx.spawnBloodHit(_end);
          const victimOp = this.localOperators.get(ev.hit.targetId) ?? this.remotes.get(ev.hit.targetId)?.operator;
          victimOp?.triggerHitFlash();
          if (isMe) {
            this.hud.notifyHit(ev.hit.damage, ev.hit.group, ev.hit.wallsPenetrated, ev.hit.killed);
            this.sfx.playHitMarker(ev.hit.group === 0, ev.hit.killed);
          } else if (ev.hit.targetId === this.myId) {
            // Tactile armored aimpunch flinch when shot — subtle and physical without freezing movement
            const flinch = ev.hit.group === 0 ? 28 : 14;
            this.shotPitchVel += flinch;
            this.shotYawVel += (Math.random() - 0.5) * flinch * 0.6;
            this.shotRollImpulse += (Math.random() < 0.5 ? -1 : 1) * 0.009;
          }
        }
      } else if (ev.type === 'kill') {
        this.hud.pushKill(ev, this.myId);
      } else if (ev.type === 'banner') {
        this.hud.showBanner(ev.title, ev.subtitle, 2800);
        if (ev.title.includes('ROUND')) this.fx.clearDecals();
      }
    }
  }

  // ---------- Online snapshots & reconciliation ----------

  private onSnapshot(s: SnapshotMsg, recvTime: number): void {
    this.lastSnapTick = s.tick;
    this.lastSnapRecv = recvTime;
    this.onlinePhase = s.match.phase;
    this.onlineRound = s.match.round;
    this.onlineOvertime = s.match.overtime;
    this.onlineScore = s.match.score;
    this.onlineTimeLeft = s.match.timeLeftSec;
    this.onlinePlayers = s.players;

    const seen = new Set<number>();
    for (const p of s.players) {
      if (p.id === this.myId) {
        this.reconcileLocal(p);
        continue;
      }
      seen.add(p.id);
      let r = this.remotes.get(p.id);
      if (!r || r.team !== p.team) {
        if (r) this.operatorsRoot.remove(r.operator.root);
        const op = new OperatorMesh(p.id, p.team);
        this.operatorsRoot.add(op.root);
        r = { id: p.id, team: p.team, samples: [], operator: op };
        this.remotes.set(p.id, r);
      }
      r.samples.push({
        tick: s.tick,
        x: p.x,
        y: p.y,
        z: p.z,
        vx: p.vx,
        vz: p.vz,
        yaw: p.yaw,
        pitch: p.pitch,
        duck: p.duck / 255,
        alive: (p.flags & 4) !== 0,
        weaponId: p.weaponId,
      });
      if (r.samples.length > 64) r.samples.shift();
    }

    for (const [id, r] of this.remotes) {
      if (!seen.has(id)) {
        this.operatorsRoot.remove(r.operator.root);
        this.remotes.delete(id);
      }
    }
  }

  private reconcileLocal(p: SnapshotPlayer): void {
    const wasWeapon = this.onlineWeaponId;
    const wasReloading = this.onlineReloading;
    const wasScope = this.onlineScopeLevel;

    this.myTeam = p.team;
    this.onlineAlive = (p.flags & 4) !== 0;
    this.onlineHp = p.hp;
    this.onlineWeaponId = p.weaponId;
    this.onlineSlot = p.activeSlot;
    this.onlinePrimary = p.primaryId;
    this.onlineSecondary = p.secondaryId;
    this.onlineAmmo = p.ammo;
    this.onlineReserve = p.reserve;
    this.onlineScopeLevel = p.scopeLevel;
    this.onlineSprayIndex = p.sprayIndex;
    this.onlineReloading = (p.flags & 16) !== 0;

    const now = performance.now() / 1000;
    if (this.onlineWeaponId !== wasWeapon) {
      this.onlineDrawStartAt = now;
      this.onlineReloading = false;
    }
    if (this.onlineReloading && !wasReloading) {
      this.onlineReloadStartAt = now;
      this.sfx.playReload();
    }
    if (this.onlineScopeLevel !== wasScope) {
      this.sfx.playScope();
    }

    if (!this.spawned) {
      this.state = createMoveState(p.x, p.y, p.z, p.yaw);
      this.yaw = p.yaw;
      this.snapRenderState();
      this.spawned = true;
      return;
    }

    // Round reset teleport check
    if (this.onlinePhase === 'freeze' && Math.hypot(this.state.x - p.x, this.state.z - p.z) > 3.5) {
      this.state = createMoveState(p.x, p.y, p.z, p.yaw);
      this.yaw = p.yaw;
      this.pitch = 0;
      this.history.clear();
      this.snapRenderState();
      return;
    }

    const h = this.history.get(p.lastCmdTick);
    if (h) {
      const err = Math.hypot(h.x - p.x, h.y - p.y, h.z - p.z);
      this.predError = this.predError * 0.9 + err * 0.1;
      if (err < 0.002) {
        this.pruneHistory(p.lastCmdTick);
        return;
      }
    }

    const s = this.state;
    s.x = p.x; s.y = p.y; s.z = p.z;
    s.vx = p.vx; s.vy = p.vy; s.vz = p.vz;
    s.grounded = (p.flags & 1) !== 0;
    s.ducked = (p.flags & 2) !== 0;
    s.duckAmount = p.duck / 255;
    s.stamina = p.stamina / 3;
    s.jumpHeld = h ? (h.cmd.buttons & Buttons.Jump) !== 0 : s.jumpHeld;
    this.pruneHistory(p.lastCmdTick);
    for (const e of this.history.values()) {
      playerMove(s, e.cmd, this.world, TICK_DT, { maxSpeedUnits: e.maxSpeedUnits, frozen: e.frozen });
      e.x = s.x; e.y = s.y; e.z = s.z;
    }
    this.cur.set(s.x, s.y, s.z);
    this.curEye = eyeHeight(s);
  }

  private pruneHistory(upTo: number): void {
    for (const t of this.history.keys()) {
      if (t > upTo) break;
      this.history.delete(t);
    }
  }

  // ---------- 3rd-person Operator updates ----------

  private ensureLocalOperator(id: number, team: TeamIndex): OperatorMesh {
    let op = this.localOperators.get(id);
    if (!op) {
      op = new OperatorMesh(id, team);
      this.localOperators.set(id, op);
      this.operatorsRoot.add(op.root);
    }
    return op;
  }

  private updateActors(dt: number): void {
    if (this.localSim) {
      for (const p of this.localSim.players.values()) {
        if (p.id === this.myId) continue;
        const op = this.ensureLocalOperator(p.id, p.team);
        op.update(dt, {
          x: p.move.x,
          y: p.move.y,
          z: p.move.z,
          vx: p.move.vx,
          vz: p.move.vz,
          yaw: p.move.yaw,
          pitch: p.move.pitch,
          duckAmount: p.move.duckAmount,
          alive: p.alive,
          weaponId: this.localSim.activeWeaponId(p),
        });
      }
      return;
    }

    if (this.remotes.size === 0) return;
    const now = performance.now();
    const renderTick = this.lastSnapTick + (now - this.lastSnapRecv) / TICK_MS - INTERP_TICKS;
    for (const r of this.remotes.values()) {
      const smp = r.samples;
      if (smp.length === 0) continue;
      let a = smp[0];
      let b = smp[smp.length - 1];
      for (let i = smp.length - 1; i > 0; i--) {
        if (smp[i - 1].tick <= renderTick) {
          a = smp[i - 1];
          b = smp[i];
          break;
        }
      }
      const span = b.tick - a.tick;
      const t = span > 0 ? Math.max(0, Math.min(1, (renderTick - a.tick) / span)) : 1;
      r.operator.update(dt, {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
        vx: a.vx + (b.vx - a.vx) * t,
        vz: a.vz + (b.vz - a.vz) * t,
        yaw: lerpAngle(a.yaw, b.yaw, t),
        pitch: a.pitch + (b.pitch - a.pitch) * t,
        duckAmount: a.duck + (b.duck - a.duck) * t,
        alive: b.alive,
        weaponId: b.weaponId,
      });
    }
  }

  // ---------- Helpers & HUD state ----------

  private snapRenderState(): void {
    this.cur.set(this.state.x, this.state.y, this.state.z);
    this.prev.copy(this.cur);
    this.curEye = this.prevEye = eyeHeight(this.state);
  }

  private isLocalAlive(): boolean {
    if (this.localSim) return this.localSim.players.get(this.myId)?.alive ?? true;
    return this.onlineAlive;
  }

  private getActiveWeaponId(): WeaponId {
    if (this.localSim) {
      const me = this.localSim.players.get(this.myId);
      return me ? this.localSim.activeWeaponId(me) : 'ak47';
    }
    return this.onlineWeaponId;
  }

  private getScopeLevel(): number {
    if (this.localSim) {
      const me = this.localSim.players.get(this.myId);
      return me ? this.localSim.activeRuntime(me).scopeLevel : 0;
    }
    return this.onlineScopeLevel;
  }

  private getSprayIndex(): number {
    if (this.localSim) {
      const me = this.localSim.players.get(this.myId);
      return me ? this.localSim.activeRuntime(me).sprayIndex : 0;
    }
    return this.onlineSprayIndex;
  }

  private getDrawFrac(): number {
    const def = WEAPONS[this.getActiveWeaponId()];
    if (this.localSim) {
      const me = this.localSim.players.get(this.myId)!;
      const rt = this.localSim.activeRuntime(me);
      const rem = Math.max(0, rt.drawEnd - this.localSim.simTime);
      return 1 - Math.min(1, rem / Math.max(0.05, def.drawTime));
    }
    const elapsed = performance.now() / 1000 - this.onlineDrawStartAt;
    return Math.min(1, Math.max(0, elapsed / Math.max(0.05, def.drawTime)));
  }

  private getReloadFrac(): number | null {
    const def = WEAPONS[this.getActiveWeaponId()];
    if (def.reloadTime <= 0) return null;
    if (this.localSim) {
      const me = this.localSim.players.get(this.myId)!;
      const rt = this.localSim.activeRuntime(me);
      if (rt.reloadEnd <= 0) return null;
      const rem = Math.max(0, rt.reloadEnd - this.localSim.simTime);
      return 1 - Math.min(1, rem / def.reloadTime);
    }
    if (!this.onlineReloading) return null;
    const elapsed = performance.now() / 1000 - this.onlineReloadStartAt;
    return Math.min(1, Math.max(0, elapsed / def.reloadTime));
  }

  private buildHudState(wDef: (typeof WEAPONS)[WeaponId], rec: { pitch: number; yaw: number }): HudFrameState {
    // Exact screen projection of the next bullet's recoil offset relative to camera center
    const focalPx = (innerHeight * 0.5) / Math.tan((this.camera.fov * DEG2RAD) * 0.5);
    const remPitchDeg = rec.pitch - (this.punchPitchDeg + this.shotPitchImpulseDeg);
    const remYawDeg = rec.yaw - (this.punchYawDeg + this.shotYawImpulseDeg);
    const recoilOffsetPx = {
      x: -Math.tan(remYawDeg * DEG2RAD) * focalPx,
      y: -Math.tan(remPitchDeg * DEG2RAD) * focalPx,
    };

    // Spread inaccuracy gap
    let inaccDeg: number;
    if (this.localSim) {
      const me = this.localSim.players.get(this.myId)!;
      inaccDeg = currentInaccuracy(wDef, this.localSim.activeRuntime(me), me.move);
    } else {
      const dummyRt = createWeaponRuntime(wDef);
      dummyRt.scopeLevel = this.onlineScopeLevel;
      dummyRt.bloom = this.onlineSprayIndex * wDef.spread.perShot * 0.4;
      inaccDeg = currentInaccuracy(wDef, dummyRt, this.state);
    }
    const spreadGapPx = 4 + Math.tan(Math.min(18, inaccDeg) * DEG2RAD) * focalPx * 0.45;

    if (this.localSim) {
      const sim = this.localSim;
      const me = sim.players.get(this.myId)!;
      const rt = sim.activeRuntime(me);
      const players: HudPlayerRow[] = [...sim.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        team: p.team,
        alive: p.alive,
        hp: p.hp,
        kills: p.kills,
        deaths: p.deaths,
        isBot: p.isBot,
        isLocal: p.id === this.myId,
      }));
      return {
        mode: sim.mode,
        online: false,
        roomLabel: this.statusLabel,
        phase: sim.phase,
        round: sim.score.round,
        overtime: sim.score.overtime,
        score: [sim.score.score[0], sim.score.score[1]],
        myTeam: me.team,
        timeLeftSec: sim.phaseRemainingSec,
        alive: me.alive,
        hp: me.hp,
        weaponId: sim.activeWeaponId(me),
        activeSlot: me.activeSlot,
        primaryId: me.slots[1],
        secondaryId: me.slots[2],
        ammo: rt.ammo,
        reserve: rt.reserve,
        reloadFrac: this.getReloadFrac(),
        scoped: wDef.scope !== undefined && rt.scopeLevel > 0,
        scopeLevel: rt.scopeLevel,
        recoilOffsetPx,
        spreadGapPx,
        speedUnits: horizontalSpeedUnits(me.move),
        tick: sim.tick,
        pingMs: 0,
        predErrorMm: 0,
        snapshotsPerSec: 0,
        kbInPerSec: 0,
        players,
      };
    }

    const players: HudPlayerRow[] = this.onlinePlayers.map((p) => ({
      id: p.id,
      name: p.name,
      team: p.team,
      alive: (p.flags & 4) !== 0,
      hp: p.hp,
      kills: p.kills,
      deaths: p.deaths,
      isBot: (p.flags & 8) !== 0,
      isLocal: p.id === this.myId,
    }));
    return {
      mode: 'duel',
      online: true,
      roomLabel: this.statusLabel,
      phase: this.onlinePhase,
      round: this.onlineRound,
      overtime: this.onlineOvertime,
      score: this.onlineScore,
      myTeam: this.myTeam,
      timeLeftSec: this.onlineTimeLeft,
      alive: this.onlineAlive,
      hp: this.onlineHp,
      weaponId: this.onlineWeaponId,
      activeSlot: this.onlineSlot,
      primaryId: this.onlinePrimary,
      secondaryId: this.onlineSecondary || sidearmFor(0),
      ammo: this.onlineAmmo,
      reserve: this.onlineReserve,
      reloadFrac: this.getReloadFrac(),
      scoped: wDef.scope !== undefined && this.onlineScopeLevel > 0,
      scopeLevel: this.onlineScopeLevel,
      recoilOffsetPx,
      spreadGapPx,
      speedUnits: horizontalSpeedUnits(this.state),
      tick: this.tick,
      pingMs: this.net?.stats.pingMs ?? 0,
      predErrorMm: this.predError * 1000,
      snapshotsPerSec: this.net?.stats.snapshotsPerSec ?? 0,
      kbInPerSec: (this.net?.stats.bytesInPerSec ?? 0) / 1024,
      players,
    };
  }
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
