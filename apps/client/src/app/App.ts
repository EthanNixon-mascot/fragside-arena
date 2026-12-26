import * as THREE from 'three';
import {
  buildGrayboxMap,
  CollisionWorld,
  PICKABLE_WEAPONS,
  WEAPONS,
  type BotDifficulty,
  type MapData,
  type WeaponId,
} from '@fragside/shared';
import { SoundFX } from '../audio/SoundFX';
import { GameSession, type SessionConfig } from '../game/GameSession';
import { Input } from '../input/Input';
import { buildEnvironment, buildMapMeshes } from '../render/MapRenderer';
import { OperatorMesh } from '../render/OperatorMesh';
import { loadSettings, type Settings } from '../settings/Settings';
import { h } from '../ui/dom';
import { Hud } from '../ui/Hud';
import { SettingsPanel } from '../ui/SettingsPanel';
import { WeaponPickModal } from '../ui/WeaponPickModal';

type AppState = 'menu' | 'game';

const BUILD = import.meta.env.VITE_BUILD_ID ?? 'dev';

/**
 * Top-level application state machine (Main Menu ⇄ Active 128-Tick GameSession).
 * Coordinates world + viewmodel rendering, pointer lock, ESC pause menu, Weapon Loadout Rack [B],
 * TAB scoreboard, and persistent Settings.
 */
export class App {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly map: MapData;
  private readonly world: CollisionWorld;
  private readonly settings: Settings;
  private readonly input: Input;
  private readonly sfx = new SoundFX();
  private readonly menuCamera: THREE.PerspectiveCamera;
  private readonly menuOperator: OperatorMesh;
  private readonly hud: Hud;
  private readonly settingsPanel: SettingsPanel;
  private readonly weaponModal: WeaponPickModal;
  private readonly menuEl: HTMLElement;
  private readonly pauseEl: HTMLElement;
  private readonly pauseHint: HTMLElement;
  private readonly toastEl: HTMLElement;

  private state: AppState = 'menu';
  private session: GameSession | null = null;
  private botDifficulty: BotDifficulty = 'challenging';
  private favoriteWeapon: WeaponId = (localStorage.getItem('fragside-arena.weapon') as WeaponId) || 'ak47';
  private suppressPauseOnUnlock = false;
  private last = performance.now();
  private menuTime = 0;
  private readonly devNoLock: boolean;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly ui: HTMLElement) {
    if (!WEAPONS[this.favoriteWeapon]?.pickable) this.favoriteWeapon = 'ak47';
    this.settings = loadSettings();
    this.sfx.volume = this.settings.masterVolume;

    const isSoftwareGl = detectSoftwareWebGL();
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(devicePixelRatio, 2));
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.renderer.shadowMap.enabled = !isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;

    this.map = buildGrayboxMap();
    this.world = new CollisionWorld(this.map);
    this.scene.add(buildMapMeshes(this.map));
    buildEnvironment(this.scene, this.map);
    this.menuCamera = new THREE.PerspectiveCamera(44, innerWidth / innerHeight, 0.1, 1200);
    this.menuOperator = new OperatorMesh(900, 0);
    this.scene.add(this.menuOperator.root);

    this.devNoLock = new URLSearchParams(location.search).get('dev') === 'nolock';

    this.input = new Input(canvas, this.settings.bindings);
    this.input.rawInput = this.settings.rawInput;
    this.input.allowUnlockedInput = this.devNoLock;

    this.hud = new Hud(this.settings);
    this.hud.onOpenWeaponPick = () => this.toggleWeaponModal();
    this.weaponModal = new WeaponPickModal();
    this.settingsPanel = new SettingsPanel(this.settings, this.input, () => {
      this.sfx.volume = this.settings.masterVolume;
    });

    this.menuEl = this.buildMenu();
    this.pauseHint = h('p', { class: 'hint' }, '');
    this.pauseEl = this.buildPause();
    this.toastEl = h('div', { class: 'toast hidden' });
    ui.append(this.menuEl, this.hud.el, this.weaponModal.el, this.pauseEl, this.settingsPanel.el, this.toastEl);

    this.input.onLockChange = (locked) => this.onLockChange(locked);
    this.input.onLockError = () => {
      this.pauseHint.textContent = 'Click RESUME to capture the mouse.';
    };
    this.input.onScoreboard = (down) => {
      if (this.state === 'game') this.hud.setScoreboardOpen(down);
    };
    this.input.onWeaponPick = () => {
      if (this.state === 'game') this.toggleWeaponModal();
    };
    this.input.onEscape = () => {
      if (this.settingsPanel.isOpen) {
        this.settingsPanel.close();
      } else if (this.weaponModal.isOpen) {
        this.weaponModal.close();
        this.resume();
      } else if (this.state === 'game' && this.devNoLock) {
        const paused = !this.pauseEl.classList.contains('hidden');
        this.pauseEl.classList.toggle('hidden', paused);
        this.input.enabled = paused;
      }
    };

    this.weaponModal.onPick = (weaponId) => {
      this.setFavoriteWeapon(weaponId);
      this.session?.pickWeapon(weaponId);
    };
    this.weaponModal.onClose = () => {
      if (this.state === 'game' && this.pauseEl.classList.contains('hidden')) {
        this.resume();
      }
    };
    this.settingsPanel.onClose = () => {
      if (this.state === 'game') this.pauseEl.classList.remove('hidden');
    };

    // Clicking the canvas while in-game with no modal open locks pointer immediately
    this.canvas.addEventListener('click', () => {
      if (
        this.state === 'game' &&
        !this.devNoLock &&
        !this.input.locked &&
        this.pauseEl.classList.contains('hidden') &&
        !this.weaponModal.isOpen &&
        !this.settingsPanel.isOpen
      ) {
        void this.input.lock();
      }
    });

    addEventListener('resize', () => this.resize());
    this.handleUrlParams();
    this.refreshStatus();
    requestAnimationFrame(() => this.loop());
  }

  private handleUrlParams(): void {
    const params = new URLSearchParams(location.search);
    const wep = params.get('weapon') as WeaponId | null;
    if (wep && WEAPONS[wep]?.pickable) {
      this.setFavoriteWeapon(wep);
    }
    const auto = params.get('autostart');
    if (auto === 'bot' || auto === 'offline') {
      queueMicrotask(() => {
        this.startSession({ kind: 'bot', difficulty: this.botDifficulty, name: this.playerName(), primary: this.favoriteWeapon });
        this.applyForcedSlotOrWeapon(wep);
      });
    } else if (auto === 'training') {
      queueMicrotask(() => {
        this.startSession({ kind: 'training', name: this.playerName(), primary: this.favoriteWeapon });
        this.applyForcedSlotOrWeapon(wep);
      });
    } else if (auto === 'online') {
      queueMicrotask(() => {
        this.startSession({ kind: 'online', room: 'arena', name: this.playerName(), primary: this.favoriteWeapon });
      });
    }
  }

  /** Allows `?weapon=usp|glock|knife` QA URLs to inspect sidearms and combat knife directly. */
  private applyForcedSlotOrWeapon(wep: WeaponId | null): void {
    if (!wep || !this.session) return;
    this.session.forceEquipWeapon(wep);
  }

  private playerName(): string {
    return (localStorage.getItem('fragside-arena.name') || 'Player').trim().slice(0, 24) || 'Player';
  }

  private setFavoriteWeapon(id: WeaponId): void {
    if (!WEAPONS[id]?.pickable) return;
    this.favoriteWeapon = id;
    localStorage.setItem('fragside-arena.weapon', id);
    for (const btn of this.menuEl.querySelectorAll<HTMLElement>('[data-loadout]')) {
      btn.classList.toggle('active', btn.dataset.loadout === id);
    }
  }

  // ---------- Session lifecycle ----------

  startSession(cfg: SessionConfig): void {
    this.leaveGame();
    this.menuOperator.root.visible = false;
    const sess = new GameSession(cfg, this.scene, this.map, this.world, this.input, this.settings, this.hud, this.sfx);
    sess.resize(innerWidth, innerHeight);
    sess.onDisconnect = (reason) => {
      if (this.session !== sess) return;
      this.leaveGame();
      this.toast(`Disconnected: ${reason}`);
    };
    this.session = sess;
    this.state = 'game';
    this.menuEl.classList.add('hidden');
    this.pauseEl.classList.add('hidden');
    this.weaponModal.el.classList.add('hidden');
    this.hud.show(true);

    if (this.devNoLock) {
      this.input.enabled = true;
      return;
    }
    void this.input.lock();
  }

  leaveGame(): void {
    if (this.session) {
      this.session.dispose();
      this.session = null;
    }
    this.suppressPauseOnUnlock = true;
    this.input.enabled = false;
    this.input.unlock();
    this.suppressPauseOnUnlock = false;
    this.state = 'menu';
    this.menuOperator.root.visible = true;
    this.hud.show(false);
    this.weaponModal.el.classList.add('hidden');
    this.pauseEl.classList.add('hidden');
    this.settingsPanel.el.classList.add('hidden');
    this.menuEl.classList.remove('hidden');
    this.refreshStatus();
  }

  private toggleWeaponModal(): void {
    if (!this.session) return;
    if (this.weaponModal.isOpen) {
      this.weaponModal.close();
      return;
    }
    this.pauseEl.classList.add('hidden');
    this.suppressPauseOnUnlock = true;
    this.input.enabled = false;
    this.input.unlock();
    this.suppressPauseOnUnlock = false;
    const sub =
      this.session.matchMode === 'training'
        ? 'Training Range · Equips immediately with unlimited reserve ammo'
        : 'Equips immediately during Freeze Time (or next round once live)';
    this.weaponModal.open(this.session.preferredPrimary, sub);
  }

  private onLockChange(locked: boolean): void {
    if (this.state !== 'game') return;
    this.input.enabled = locked;
    if (locked) {
      this.pauseEl.classList.add('hidden');
      this.weaponModal.el.classList.add('hidden');
      this.pauseHint.textContent = '';
    } else if (!this.suppressPauseOnUnlock && !this.settingsPanel.isOpen && !this.weaponModal.isOpen) {
      this.pauseEl.classList.remove('hidden');
    }
  }

  private resume(): void {
    this.pauseEl.classList.add('hidden');
    this.weaponModal.el.classList.add('hidden');
    if (this.devNoLock) {
      this.input.enabled = true;
      return;
    }
    void this.input.lock();
  }

  // ---------- Frame loop ----------

  private loop(): void {
    requestAnimationFrame(() => this.loop());
    const now = performance.now();
    const dt = (now - this.last) / 1000;
    this.last = now;

    if (this.state === 'game' && this.session) {
      this.session.frame(dt);
      this.renderer.render(this.scene, this.session.camera);
      this.session.renderViewmodel(this.renderer);
    } else {
      this.menuTime += dt;
      const sway = Math.sin(this.menuTime * 0.42);
      this.menuOperator.update(dt, {
        x: 0.0,
        y: 0.0,
        z: 10.6,
        vx: 0,
        vz: 0,
        yaw: Math.PI + 0.24 + sway * 0.04,
        pitch: Math.sin(this.menuTime * 0.7) * 0.03,
        duckAmount: 0,
        alive: true,
        weaponId: this.favoriteWeapon,
      });
      this.menuCamera.position.set(0.32 + sway * 0.22, 1.38, 13.45);
      this.menuCamera.lookAt(-0.04, 1.14, 10.2);
      this.renderer.render(this.scene, this.menuCamera);
    }
  }

  private resize(): void {
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.menuCamera.aspect = innerWidth / innerHeight;
    this.menuCamera.updateProjectionMatrix();
    this.session?.resize(innerWidth, innerHeight);
  }

  // ---------- UI Builders ----------

  private buildMenu(): HTMLElement {
    const soon = (label: string, phase: string, sub: string) =>
      h(
        'button',
        { class: 'menu-btn disabled', disabled: true, title: `Arrives in ${phase}` },
        h('span', { class: 'mb-title' }, label),
        h('span', { class: 'mb-sub' }, sub),
        h('span', { class: 'tag' }, phase),
      );

    const nameInput = h('input', {
      id: 'player-name',
      maxlength: '24',
      value: localStorage.getItem('fragside-arena.name') || '',
      placeholder: 'Player',
    }) as HTMLInputElement;
    nameInput.addEventListener('change', () => localStorage.setItem('fragside-arena.name', nameInput.value.trim()));

    const roomInput = h('input', {
      id: 'room-code',
      maxlength: '32',
      value: 'arena',
      placeholder: 'room: arena',
      title: 'Share the same room code with a friend for an online 1v1 duel (bot fills while solo)',
    }) as HTMLInputElement;

    const diffBtns: HTMLElement[] = [];
    const diffs: [BotDifficulty, string][] = [
      ['easy', 'EASY'],
      ['challenging', 'CHALLENGING'],
      ['hard', 'HARD'],
    ];
    for (const [d, lbl] of diffs) {
      const b = h(
        'button',
        {
          class: `pill-btn${d === this.botDifficulty ? ' active' : ''}`,
          onclick: () => {
            this.botDifficulty = d;
            for (const x of diffBtns) x.classList.toggle('active', x === b);
          },
        },
        lbl,
      );
      diffBtns.push(b);
    }

    const loadoutPills = PICKABLE_WEAPONS.map((wid) => {
      const btn = h(
        'button',
        {
          class: `pill-btn${wid === this.favoriteWeapon ? ' active' : ''}`,
          'data-loadout': wid,
          onclick: () => this.setFavoriteWeapon(wid),
        },
        WEAPONS[wid].name,
      );
      return btn;
    });

    return h(
      'div',
      { class: 'menu' },
      h(
        'div',
        { class: 'menu-left' },
        h('div', { class: 'logo' }, 'FRAGSIDE', h('span', {}, 'ARENA')),
        h('div', { class: 'logo-sub' }, '1v1 · 2v2 · 128-TICK TACTICAL FPS'),

        h(
          'div',
          { class: 'menu-group' },
          h('div', { class: 'group-label' }, 'PLAY NOW'),
          h(
            'button',
            {
              class: 'menu-btn primary',
              id: 'btn-play-bot',
              onclick: () =>
                this.startSession({
                  kind: 'bot',
                  difficulty: this.botDifficulty,
                  name: this.playerName(),
                  primary: this.favoriteWeapon,
                }),
            },
            h('span', { class: 'mb-title' }, 'VS BOT · 1v1 DUEL'),
            h('span', { class: 'mb-sub' }, 'MR12 + MR3 Overtime · Intelligent LOS AI · All weapons'),
          ),
          h('div', { class: 'pill-row' }, h('span', { class: 'pill-lbl' }, 'BOT TIER'), ...diffBtns),

          h(
            'button',
            {
              class: 'menu-btn',
              id: 'btn-play-training',
              onclick: () =>
                this.startSession({
                  kind: 'training',
                  name: this.playerName(),
                  primary: this.favoriteWeapon,
                }),
            },
            h('span', { class: 'mb-title' }, 'TRAINING RANGE'),
            h('span', { class: 'mb-sub' }, '5 target bots · Spray patterns · Wood/Glass/Drywall wallbangs'),
          ),

          h(
            'div',
            { class: 'online-row' },
            h(
              'button',
              {
                class: 'menu-btn',
                id: 'btn-play-online',
                onclick: () => {
                  const room = roomInput.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32) || 'arena';
                  this.startSession({
                    kind: 'online',
                    room,
                    name: this.playerName(),
                    primary: this.favoriteWeapon,
                  });
                },
              },
              h('span', { class: 'mb-title' }, '1v1 ONLINE DUEL'),
              h('span', { class: 'mb-sub' }, '128-tick server · Solo bot-fill until friend joins room'),
            ),
            roomInput,
          ),
        ),

        h(
          'div',
          { class: 'menu-group' },
          h('div', { class: 'group-label' }, 'RANKED QUEUES'),
          soon('1v1 RANKED QUEUE', 'PHASE 5', 'Steam matchmaking · Glicko-2 ELO & monthly ladder'),
          soon('2v2 PARTY QUEUE', 'PHASE 5', 'Queue with a friend against another duo'),
        ),

        h(
          'div',
          { class: 'menu-group' },
          h(
            'button',
            { class: 'menu-btn', id: 'btn-settings', onclick: () => this.settingsPanel.open() },
            h('span', { class: 'mb-title' }, 'SETTINGS & CONTROLS'),
            h('span', { class: 'mb-sub' }, 'CS sensitivity · FOV · Key & mouse-wheel bindings'),
          ),
        ),
      ),

      h(
        'div',
        { class: 'menu-right' },
        h(
          'div',
          { class: 'card' },
          h('div', { class: 'card-title' }, 'OPERATOR & STARTING RIFLE'),
          h('label', { class: 'row' }, h('span', {}, 'Name'), nameInput),
          h('div', { class: 'loadout-pills' }, ...loadoutPills),
          h('p', { class: 'hint' }, 'Press [B] in-game to change weapons every round, or [1] Primary · [2] Sidearm · [3] Knife · [Q] Quick-switch.'),
        ),
        h(
          'div',
          { class: 'card' },
          h('div', { class: 'card-title' }, 'ACCOUNT & LADDER'),
          h('button', { class: 'btn steam', disabled: true, title: 'Arrives in Phase 5' }, 'SIGN IN THROUGH STEAM'),
          h('p', { class: 'hint' }, 'Steam login, ELO ratings and the monthly ladder arrive in Phase 5–6.'),
        ),
        h('div', { class: 'card', id: 'server-card' }, h('div', { class: 'card-title' }, '128-TICK SERVER'), h('pre', { id: 'server-status' }, '…')),
      ),
      h('div', { class: 'menu-foot' }, `FRAGSIDE ARENA · build ${BUILD} · Phase 2 Military Art Pass · Open-Licensed CC0 / CC-BY 4.0 Assets (CREDITS.md)`),
    );
  }

  private buildPause(): HTMLElement {
    return h(
      'div',
      { class: 'overlay pause hidden' },
      h(
        'div',
        { class: 'pause-box' },
        h('h2', {}, 'MATCH PAUSED'),
        h('button', { class: 'btn primary wide', onclick: () => this.resume() }, 'RESUME'),
        h('button', { class: 'btn wide', onclick: () => this.toggleWeaponModal() }, 'WEAPON LOADOUT [B]'),
        h(
          'button',
          {
            class: 'btn wide',
            onclick: () => {
              this.pauseEl.classList.add('hidden');
              this.settingsPanel.open();
            },
          },
          'SETTINGS & CONTROLS',
        ),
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
      .then(
        (s: {
          build: string;
          uptimeSec: number;
          sessions: number;
          rooms: { roomId: string; players: number; tickRate: number; p99Ms: number }[];
        }) => {
          const rooms = s.rooms.map(
            (r) => `  ${r.roomId.padEnd(12)} ${r.players}p  ${r.tickRate.toFixed(0)} Hz  p99 ${r.p99Ms.toFixed(2)} ms`,
          );
          el.textContent = [
            `online   ${s.sessions} player(s)`,
            `build    ${s.build}`,
            `uptime   ${Math.round(s.uptimeSec / 60)} min`,
            rooms.length ? 'rooms' : 'rooms    none',
            ...rooms,
          ].join('\n');
        },
      )
      .catch(() => {
        el.textContent = 'local mode ready';
      });
  }
}

function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(
      ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    );
    return /SwiftShader|llvmpipe|Software Rasterizer/i.test(renderer);
  } catch {
    return false;
  }
}
