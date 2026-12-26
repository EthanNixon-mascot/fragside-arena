import * as THREE from 'three';
import { buildGrayboxMap, CollisionWorld, type MapData } from '@fragside/shared';
import { Input } from '../input/Input';
import { loadSettings, type Settings } from '../settings/Settings';
import { buildEnvironment, buildMapMeshes } from '../render/MapRenderer';
import { Sandbox, type SandboxMode } from '../game/Sandbox';
import { Hud } from '../ui/Hud';
import { SettingsPanel } from '../ui/SettingsPanel';
import { h } from '../ui/dom';

type AppState = 'menu' | 'game';

const BUILD = import.meta.env.VITE_BUILD_ID ?? 'dev';

/**
 * Top-level state machine: main menu ⇄ game. Owns the renderer, the scene (shared by the menu
 * backdrop and the game), input, settings and all overlays.
 */
export class App {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly map: MapData;
  private readonly world: CollisionWorld;
  private readonly settings: Settings;
  private readonly input: Input;
  private readonly menuCamera: THREE.PerspectiveCamera;
  private readonly hud: Hud;
  private readonly settingsPanel: SettingsPanel;
  private readonly menuEl: HTMLElement;
  private readonly pauseEl: HTMLElement;
  private readonly pauseHint: HTMLElement;
  private readonly toastEl: HTMLElement;
  private state: AppState = 'menu';
  private sandbox: Sandbox | null = null;
  private last = performance.now();
  private menuTime = 0;
  /** QA/screenshot mode: in-game view without requiring pointer lock. */
  private readonly devNoLock: boolean;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly ui: HTMLElement) {
    this.settings = loadSettings();
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;

    this.map = buildGrayboxMap();
    this.world = new CollisionWorld(this.map);
    this.scene.add(buildMapMeshes(this.map));
    buildEnvironment(this.scene, this.map);
    this.menuCamera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 1200);

    this.input = new Input(canvas, this.settings.bindings);
    this.input.rawInput = this.settings.rawInput;
    this.hud = new Hud(this.settings);
    this.settingsPanel = new SettingsPanel(this.settings, this.input, () => {});
    this.menuEl = this.buildMenu();
    this.pauseHint = h('p', { class: 'hint' }, '');
    this.pauseEl = this.buildPause();
    this.toastEl = h('div', { class: 'toast hidden' });
    ui.append(this.menuEl, this.hud.el, this.pauseEl, this.settingsPanel.el, this.toastEl);

    this.input.onLockChange = (locked) => this.onLockChange(locked);
    this.input.onLockError = () => {
      this.pauseHint.textContent = 'The browser blocked mouse capture for a moment — click RESUME again.';
    };
    this.input.onEscape = () => {
      if (this.settingsPanel.isOpen) this.settingsPanel.close();
    };
    this.settingsPanel.onClose = () => {
      if (this.state === 'game') this.pauseEl.classList.remove('hidden');
    };

    addEventListener('resize', () => this.resize());
    this.devNoLock = new URLSearchParams(location.search).get('dev') === 'nolock';
    const auto = new URLSearchParams(location.search).get('autostart');
    if (auto === 'offline' || auto === 'online') queueMicrotask(() => this.startSandbox(auto));
    this.refreshStatus();
    requestAnimationFrame(() => this.loop());
  }

  // ---------- state transitions ----------

  startSandbox(mode: SandboxMode): void {
    this.leaveGame();
    const name = (localStorage.getItem('fragside-arena.name') || 'Player').slice(0, 24);
    const room = (this.menuEl.querySelector<HTMLInputElement>('#room-code')?.value || 'sandbox').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32) || 'sandbox';
    const sb = new Sandbox(mode, this.scene, this.map, this.world, this.input, this.settings, { name, room });
    sb.resize(innerWidth, innerHeight);
    sb.onDisconnect = (reason) => {
      if (this.sandbox !== sb) return;
      this.leaveGame();
      this.toast(`Disconnected: ${reason}`);
    };
    this.sandbox = sb;
    this.state = 'game';
    this.menuEl.classList.add('hidden');
    this.hud.show(true);
    this.pauseEl.classList.add('hidden');
    if (this.devNoLock) {
      this.input.enabled = true;
      return;
    }
    void this.input.lock(); // called inside the click gesture
  }

  /** Leaves the current game (closing the connection) and returns to the main menu. */
  leaveGame(): void {
    if (this.sandbox) {
      this.sandbox.dispose();
      this.sandbox = null;
    }
    this.input.enabled = false;
    this.input.unlock();
    this.state = 'menu';
    this.hud.show(false);
    this.pauseEl.classList.add('hidden');
    this.settingsPanel.el.classList.add('hidden');
    this.menuEl.classList.remove('hidden');
    this.refreshStatus();
  }

  private onLockChange(locked: boolean): void {
    if (this.state !== 'game') return;
    this.input.enabled = locked;
    if (locked) {
      this.pauseEl.classList.add('hidden');
      this.pauseHint.textContent = '';
    } else if (!this.settingsPanel.isOpen) {
      this.pauseEl.classList.remove('hidden');
    }
  }

  private resume(): void {
    if (this.devNoLock) {
      this.pauseEl.classList.add('hidden');
      return;
    }
    void this.input.lock();
  }

  // ---------- frame loop ----------

  private loop(): void {
    requestAnimationFrame(() => this.loop());
    const now = performance.now();
    const dt = (now - this.last) / 1000;
    this.last = now;
    let camera: THREE.PerspectiveCamera;
    if (this.state === 'game' && this.sandbox) {
      this.sandbox.frame(dt);
      camera = this.sandbox.camera;
      this.hud.frame(dt * 1000, this.sandbox.stats());
    } else {
      this.menuTime += dt;
      const a = this.menuTime * 0.05 + 0.6;
      this.menuCamera.position.set(Math.sin(a) * 30, 15, Math.cos(a) * 30);
      this.menuCamera.lookAt(0, 0.5, 0);
      camera = this.menuCamera;
    }
    this.renderer.render(this.scene, camera);
  }

  private resize(): void {
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.menuCamera.aspect = innerWidth / innerHeight;
    this.menuCamera.updateProjectionMatrix();
    this.sandbox?.resize(innerWidth, innerHeight);
  }

  // ---------- UI ----------

  private buildMenu(): HTMLElement {
    const soon = (label: string, phase: string, sub: string) =>
      h('button', { class: 'menu-btn disabled', disabled: true, title: `Arrives in ${phase}` },
        h('span', { class: 'mb-title' }, label), h('span', { class: 'mb-sub' }, sub), h('span', { class: 'tag' }, phase));
    const nameInput = h('input', { id: 'player-name', maxlength: '24', value: localStorage.getItem('fragside-arena.name') || '', placeholder: 'Player' }) as HTMLInputElement;
    nameInput.addEventListener('change', () => localStorage.setItem('fragside-arena.name', nameInput.value.trim()));

    return h('div', { class: 'menu' },
      h('div', { class: 'menu-left' },
        h('div', { class: 'logo' }, 'FRAGSIDE', h('span', {}, 'ARENA')),
        h('div', { class: 'logo-sub' }, '1v1 · 2v2 · 128-TICK'),
        h('div', { class: 'menu-group' },
          h('div', { class: 'group-label' }, 'PLAY'),
          soon('1v1 RANKED', 'PHASE 5', 'Matchmaking · Glicko-2 rating'),
          soon('2v2 RANKED', 'PHASE 5', 'Queue with a friend'),
          soon('VS BOT', 'PHASE 3', 'Challenging AI opponent'),
          soon('TRAINING', 'PHASE 3', 'Spray patterns · bots · weapons'),
        ),
        h('div', { class: 'menu-group' },
          h('div', { class: 'group-label' }, 'DEVELOPMENT'),
          h('button', { class: 'menu-btn primary', onclick: () => this.startSandbox('offline') },
            h('span', { class: 'mb-title' }, 'SANDBOX · OFFLINE'), h('span', { class: 'mb-sub' }, 'Movement & map test, local 128 Hz sim')),
          h('div', { class: 'online-row' },
            h('button', { class: 'menu-btn', onclick: () => this.startSandbox('online') },
              h('span', { class: 'mb-title' }, 'SANDBOX · ONLINE'), h('span', { class: 'mb-sub' }, 'Authoritative server, prediction test')),
            h('input', { id: 'room-code', maxlength: '32', placeholder: 'room: sandbox', title: 'Room code — share it to play together' }),
          ),
        ),
        h('div', { class: 'menu-group' },
          h('button', { class: 'menu-btn', onclick: () => this.settingsPanel.open() }, h('span', { class: 'mb-title' }, 'SETTINGS'), h('span', { class: 'mb-sub' }, 'Sensitivity · FOV · key bindings')),
        ),
      ),
      h('div', { class: 'menu-right' },
        h('div', { class: 'card' },
          h('div', { class: 'card-title' }, 'PROFILE'),
          h('label', { class: 'row' }, h('span', {}, 'Name'), nameInput),
          h('button', { class: 'btn steam', disabled: true, title: 'Arrives in Phase 5' }, 'SIGN IN THROUGH STEAM'),
          h('p', { class: 'hint' }, 'Steam sign-in, ranks and the monthly ladder arrive in Phase 5–6.'),
        ),
        h('div', { class: 'card', id: 'server-card' }, h('div', { class: 'card-title' }, 'SERVER'), h('pre', { id: 'server-status' }, '…')),
      ),
      h('div', { class: 'menu-foot' }, `FRAGSIDE ARENA · build ${BUILD} · Phase 0 foundation`),
    );
  }

  private buildPause(): HTMLElement {
    return h('div', { class: 'overlay pause hidden' },
      h('div', { class: 'pause-box' },
        h('h2', {}, 'MENU'),
        h('button', { class: 'btn primary wide', onclick: () => this.resume() }, 'RESUME'),
        h('button', { class: 'btn wide', onclick: () => { this.pauseEl.classList.add('hidden'); this.settingsPanel.open(); } }, 'SETTINGS'),
        h('button', { class: 'btn danger wide', onclick: () => this.leaveGame() }, 'LEAVE TO MAIN MENU'),
        this.pauseHint,
      ),
    );
  }

  private toast(msg: string): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.remove('hidden');
    setTimeout(() => this.toastEl.classList.add('hidden'), 5000);
  }

  private refreshStatus(): void {
    const el = this.menuEl.querySelector('#server-status');
    if (!el) return;
    fetch('/api/status')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((s: { build: string; uptimeSec: number; sessions: number; rooms: { roomId: string; players: number; tickRate: number; p99Ms: number }[] }) => {
        const rooms = s.rooms.map((r) => `  ${r.roomId.padEnd(12)} ${r.players}p  ${r.tickRate.toFixed(0)} Hz  p99 ${r.p99Ms.toFixed(2)} ms`);
        el.textContent = [`online   ${s.sessions} player(s)`, `build    ${s.build}`, `uptime   ${Math.round(s.uptimeSec / 60)} min`, rooms.length ? 'rooms' : 'rooms    none', ...rooms].join('\n');
      })
      .catch(() => {
        el.textContent = 'offline (static preview)';
      });
  }
}
