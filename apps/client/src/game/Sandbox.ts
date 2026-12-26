import * as THREE from 'three';
import {
  Buttons,
  createMoveState,
  DEG2RAD,
  eyeHeight,
  horizontalSpeedUnits,
  MOVE,
  playerMove,
  TICK_DT,
  TICK_MS,
  WEAPONS,
  type CollisionWorld,
  type MapData,
  type PlayerMoveState,
  type SnapshotMsg,
  type UserCmd,
} from '@fragside/shared';
import type { Input } from '../input/Input';
import { NetClient } from '../net/NetClient';
import type { Settings } from '../settings/Settings';

export type SandboxMode = 'offline' | 'online';

export interface SandboxStats {
  mode: SandboxMode;
  status: string;
  tick: number;
  speedUnits: number;
  pingMs: number;
  predErrorMm: number;
  snapshotsPerSec: number;
  kbInPerSec: number;
  remotePlayers: number;
}

interface HistoryEntry {
  cmd: UserCmd;
  x: number;
  y: number;
  z: number;
}

interface RemoteSample {
  tick: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  duck: number;
}

interface RemotePlayer {
  id: number;
  samples: RemoteSample[];
  mesh: THREE.Group;
}

/** Walk speed used by the Phase 0 sandbox (no weapons yet) — must match the server's room. */
const SANDBOX_SPEED = WEAPONS.ak47.moveSpeedUnits;
/** Remote players are rendered this many ticks in the past (≈ 2 snapshots of jitter buffer at 128 Hz + margin). */
const INTERP_TICKS = 8;
const MAX_PITCH = 89 * DEG2RAD;

/**
 * Phase 0 sandbox: the full 128 Hz fixed-step movement loop with an interpolated first-person
 * camera. Offline runs the shared sim locally; online sends commands to the authoritative server,
 * predicts locally and reconciles against snapshots (and reports the prediction error).
 */
export class Sandbox {
  readonly camera: THREE.PerspectiveCamera;
  private state: PlayerMoveState;
  private readonly prev = new THREE.Vector3();
  private readonly cur = new THREE.Vector3();
  private prevEye = 0;
  private curEye = 0;
  private yaw: number;
  private pitch = 0;
  private acc = 0;
  private tick = 0;
  private readonly history = new Map<number, HistoryEntry>();
  private net: NetClient | null = null;
  private myId = -1;
  private spawned: boolean;
  private predError = 0;
  private status = '';
  private readonly remotes = new Map<number, RemotePlayer>();
  private lastSnapTick = 0;
  private lastSnapRecv = 0;
  private readonly remoteRoot = new THREE.Group();

  onDisconnect: ((reason: string) => void) | null = null;

  constructor(
    readonly mode: SandboxMode,
    private readonly scene: THREE.Scene,
    private readonly map: MapData,
    private readonly world: CollisionWorld,
    private readonly input: Input,
    private readonly settings: Settings,
    opts: { name: string; room: string },
  ) {
    this.camera = new THREE.PerspectiveCamera(settings.fov, innerWidth / innerHeight, 0.03, 1200);
    const spawn = map.spawns[0];
    this.state = createMoveState(spawn.x, spawn.y, spawn.z, spawn.yaw);
    this.yaw = spawn.yaw;
    this.snapRenderState();
    this.scene.add(this.remoteRoot);
    this.spawned = mode === 'offline';

    if (mode === 'online') {
      this.status = 'Connecting…';
      const net = (this.net = new NetClient());
      net.onWelcome = (w) => {
        this.myId = w.playerId;
        this.status = `Room ${w.roomId}`;
      };
      net.onSnapshot = (s, t) => this.onSnapshot(s, t);
      net.onClose = (reason) => {
        this.status = `Disconnected: ${reason}`;
        this.onDisconnect?.(reason);
      };
      net.connect(opts.name, opts.room);
    } else {
      this.status = 'Offline';
    }
  }

  dispose(): void {
    this.net?.disconnect();
    this.net = null;
    this.scene.remove(this.remoteRoot);
    this.remoteRoot.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
  }

  /** Called once per rendered frame with real elapsed seconds. */
  frame(dt: number): void {
    // Mouse look is applied per frame (not per tick) for zero added latency.
    const { dx, dy } = this.input.consumeMouse();
    const k = this.settings.sensitivity * 0.022 * DEG2RAD;
    this.yaw -= dx * k;
    this.pitch -= dy * k * (this.settings.invertY ? -1 : 1);
    this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch));
    this.yaw = ((this.yaw + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;

    this.acc += Math.min(dt, 0.25);
    while (this.acc >= TICK_DT) {
      this.step();
      this.acc -= TICK_DT;
    }
    const alpha = this.acc / TICK_DT;
    this.camera.position.lerpVectors(this.prev, this.cur, alpha);
    this.camera.position.y += this.prevEye + (this.curEye - this.prevEye) * alpha;
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    if (this.camera.fov !== this.settings.fov) {
      this.camera.fov = this.settings.fov;
      this.camera.updateProjectionMatrix();
    }
    this.renderRemotes();
  }

  resize(w: number, h: number): void {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  stats(): SandboxStats {
    return {
      mode: this.mode,
      status: this.status,
      tick: this.tick,
      speedUnits: horizontalSpeedUnits(this.state),
      pingMs: this.net?.stats.pingMs ?? 0,
      predErrorMm: this.predError * 1000,
      snapshotsPerSec: this.net?.stats.snapshotsPerSec ?? 0,
      kbInPerSec: (this.net?.stats.bytesInPerSec ?? 0) / 1024,
      remotePlayers: this.remotes.size,
    };
  }

  private snapRenderState(): void {
    this.cur.set(this.state.x, this.state.y, this.state.z);
    this.prev.copy(this.cur);
    this.curEye = this.prevEye = eyeHeight(this.state);
  }

  private step(): void {
    const buttons = this.input.sampleButtons();
    this.input.consumeEdges(); // weapon slots arrive in Phase 1
    if (!this.spawned) return; // online: wait for our first snapshot
    const cmd: UserCmd = { tick: ++this.tick, buttons, yaw: this.yaw, pitch: this.pitch, weaponSlot: 0 };
    this.prev.copy(this.cur);
    this.prevEye = this.curEye;
    playerMove(this.state, cmd, this.world, TICK_DT, { maxSpeedUnits: SANDBOX_SPEED });
    if (this.mode === 'offline' && this.state.y < this.map.bounds.min[1] - 4) {
      const s = this.map.spawns[0];
      this.state = createMoveState(s.x, s.y, s.z, s.yaw);
      this.prev.set(s.x, s.y, s.z);
    }
    this.cur.set(this.state.x, this.state.y, this.state.z);
    this.curEye = eyeHeight(this.state);
    if (this.net) {
      this.history.set(cmd.tick, { cmd, x: this.state.x, y: this.state.y, z: this.state.z });
      if (this.history.size > 512) this.history.delete(this.history.keys().next().value!);
      this.net.sendCmd(cmd);
    }
  }

  private onSnapshot(s: SnapshotMsg, recvTime: number): void {
    this.lastSnapTick = s.tick;
    this.lastSnapRecv = recvTime;
    const seen = new Set<number>();
    for (const p of s.players) {
      if (p.id === this.myId) {
        this.reconcile(p);
        continue;
      }
      seen.add(p.id);
      let r = this.remotes.get(p.id);
      if (!r) {
        r = { id: p.id, samples: [], mesh: makeRemoteMesh(p.id) };
        this.remotes.set(p.id, r);
        this.remoteRoot.add(r.mesh);
      }
      r.samples.push({ tick: s.tick, x: p.x, y: p.y, z: p.z, yaw: p.yaw, duck: p.duck / 255 });
      if (r.samples.length > 64) r.samples.shift();
    }
    for (const [id, r] of this.remotes) {
      if (!seen.has(id)) {
        this.remoteRoot.remove(r.mesh);
        this.remotes.delete(id);
      }
    }
  }

  private reconcile(p: SnapshotMsg['players'][number]): void {
    if (!this.spawned) {
      this.state = createMoveState(p.x, p.y, p.z, p.yaw);
      this.yaw = p.yaw;
      this.snapRenderState();
      this.spawned = true;
      return;
    }
    const h = this.history.get(p.lastCmdTick);
    if (h) {
      const err = Math.hypot(h.x - p.x, h.y - p.y, h.z - p.z);
      this.predError = this.predError * 0.9 + err * 0.1;
      if (err < 0.001) {
        this.pruneHistory(p.lastCmdTick);
        return;
      }
    }
    // Rewind to the authoritative state and replay every command the server hasn't processed yet.
    const s = this.state;
    s.x = p.x; s.y = p.y; s.z = p.z;
    s.vx = p.vx; s.vy = p.vy; s.vz = p.vz;
    s.grounded = (p.flags & 1) !== 0;
    s.ducked = (p.flags & 2) !== 0;
    s.duckAmount = p.duck / 255;
    s.jumpHeld = h ? (h.cmd.buttons & Buttons.Jump) !== 0 : s.jumpHeld;
    this.pruneHistory(p.lastCmdTick);
    for (const e of this.history.values()) {
      playerMove(s, e.cmd, this.world, TICK_DT, { maxSpeedUnits: SANDBOX_SPEED });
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

  private renderRemotes(): void {
    if (this.remotes.size === 0) return;
    const now = performance.now();
    const renderTick = this.lastSnapTick + (now - this.lastSnapRecv) / TICK_MS - INTERP_TICKS;
    for (const r of this.remotes.values()) {
      const smp = r.samples;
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
      r.mesh.position.set(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
      r.mesh.rotation.y = lerpAngle(a.yaw, b.yaw, t);
      const duck = a.duck + (b.duck - a.duck) * t;
      r.mesh.scale.y = 1 - (1 - MOVE.crouchHeight / MOVE.standHeight) * duck;
    }
  }
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/** Phase 0 stand-in for other players: a high-contrast capsule with a facing visor. */
function makeRemoteMesh(id: number): THREE.Group {
  const g = new THREE.Group();
  g.name = `remote:${id}`;
  const h = MOVE.standHeight;
  const r = MOVE.radius;
  const body = new THREE.Mesh(
    new THREE.CapsuleGeometry(r, h - r * 2, 6, 16),
    new THREE.MeshStandardMaterial({ color: 0xff7a1a, emissive: 0x7a2a00, emissiveIntensity: 0.6, roughness: 0.6 }),
  );
  body.position.y = h / 2;
  body.castShadow = true;
  const visor = new THREE.Mesh(new THREE.BoxGeometry(r * 1.2, 0.08, 0.1), new THREE.MeshBasicMaterial({ color: 0x111111 }));
  visor.position.set(0, h - 0.2, -r * 0.9);
  g.add(body, visor);
  return g;
}
