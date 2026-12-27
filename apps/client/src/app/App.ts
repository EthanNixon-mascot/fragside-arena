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
import { QueueClient, type QueueUpdate } from '../net/QueueClient';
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
 * TAB scoreboard, live 1v1 Matchmaking Queue, and persistent Settings.
 */
export class App {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly map: MapData;
  private readonly world: CollisionWorld;
  private readonly settings: Settings;
  private readonly input: Input;
  private readonly sfx = new SoundFX();
  private readonly queue = new QueueClient();
  private readonly menuCamera: THREE.PerspectiveCamera;
  private readonly menuOperator: OperatorMesh;
  private readonly hud: Hud;
  private readonly settingsPanel: SettingsPanel;
  private readonly weaponModal: WeaponPickModal;
  private readonly menuEl: HTMLElement;
  private readonly pauseEl: HTMLElement;
  private readonly pauseHint: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly queuePillEl: HTMLElement;
  private readonly queuePillText: HTMLElement;

  private queueBtnEl!: HTMLElement;
  private queueTitleEl!: HTMLElement;
  private queueSubEl!: HTMLElement;
  private queueTagEl!: HTMLElement;
  private roomInputEl!: HTMLInputElement;

  private state: AppState = 'menu';
  private session: GameSession | null = null;
  private botDifficulty: BotDifficulty = 'challenging';
  private favoriteWeapon: WeaponId = (localStorage.getItem('fragside-arena.weapon') as WeaponId) || 'ak47';
  private suppressPauseOnUnlock = false;
  private serverQueueWaiting = 0;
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
    this.queuePillText = h('span', {}, '1v1 QUEUE · 0:00');
    this.queuePillEl = h(
      'div',
      { class: 'queue-pill hidden', id: 'queue-pill' },
      this.queuePillText,
      h('button', { onclick: () => this.queue.cancel() }, 'CANCEL'),
    );
    ui.append(this.menuEl, this.hud.el, this.weaponModal.el, this.pauseEl, this.settingsPanel.el, this.queuePillEl, this.toastEl);

    this.queue.onUpdate = (u) => this.onQueueUpdate(u);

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
    window.setInterval(() => {
      if (this.state === 'menu') this.refreshStatus();
    }, 5000);
    requestAnimationFrame(() => this.loop());
  }

  private handleUrlParams(): void {
    const params = new URLSearchParams(location.search);
    const wep = params.get('weapon') as WeaponId | null;
    if (wep && WEAPONS[wep]?.pickable) {
      this.setFavoriteWeapon(wep);
    }
    const urlRoom = sanitizeRoomCode(params.get('room') ?? '');
    if (urlRoom && this.roomInputEl) {
      this.roomInputEl.value = urlRoom;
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
        this.startSession({
          kind: 'online',
          room: urlRoom || 'arena',
          name: this.playerName(),
          primary: this.favoriteWeapon,
        });
      });
    } else if (auto === 'queue1v1') {
      queueMicrotask(() => this.toggleQueue1v1());
    } else if (urlRoom) {
      queueMicrotask(() => this.toast(`1v1 room "${urlRoom}" loaded — click 1v1 PRIVATE DUEL to join`));
    }
  }

  private toggleQueue1v1(): void {
    if (this.queue.active) {
      this.queue.cancel();
    } else {
      this.queue.start(this.playerName());
    }
  }

  private onQueueUpdate(u: QueueUpdate): void {
    if (u.state === 'connecting') {
      this.queueBtnEl.classList.add('queuing');
      this.queueTitleEl.textContent = 'CONNECTING TO 1v1 QUEUE…';
      this.queueSubEl.textContent = 'Joining 128-tick matchmaker · Click to cancel';
      this.queueTagEl.textContent = 'CANCEL';
      this.queuePillText.textContent = '1v1 QUEUE · CONNECTING…';
      this.syncQueuePillVisibility();
    } else if (u.state === 'queued') {
      const mm = Math.floor(u.elapsedSec / 60);
      const ss = String(u.elapsedSec % 60).padStart(2, '0');
      this.queueBtnEl.classList.add('queuing');
      this.queueTitleEl.textContent = `SEARCHING FOR 1v1 OPPONENT · ${mm}:${ss}`;
      this.queueSubEl.textContent = `${u.waiting} in queue · Warm up in Training/Bot while waiting, or click to cancel`;
      this.queueTagEl.textContent = 'CANCEL';
      this.queuePillText.textContent = `1v1 QUEUE · ${mm}:${ss} (${u.waiting} IN QUEUE)`;
      this.syncQueuePillVisibility();
    } else if (u.state === 'matched') {
      this.resetQueueUi();
      this.toast(`1v1 MATCH FOUND vs ${u.opponent}`);
      this.startSession({
        kind: 'online',
        room: u.roomId,
        name: this.playerName(),
        primary: this.favoriteWeapon,
      });
    } else {
      this.resetQueueUi();
      if (u.reason && u.reason !== 'cancelled' && u.reason !== 'matched') {
        this.toast(`Queue closed: ${u.reason}`);
      }
    }
  }

  private resetQueueUi(): void {
    this.queueBtnEl.classList.remove('queuing');
    this.queueTitleEl.textContent = '1v1 MATCHMAKING QUEUE';
    this.queueSubEl.textContent = 'Auto-pairs 2 players into a 128-tick MR12 + OT duel · Warm up while queued';
    this.queueTagEl.textContent = this.serverQueueWaiting > 0 ? `${this.serverQueueWaiting} WAITING` : 'LIVE';
    this.queuePillEl.classList.add('hidden');
  }

  private syncQueuePillVisibility(): void {
    this.queuePillEl.classList.toggle('hidden', !(this.queue.active && this.state === 'game'));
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
    if (cfg.kind === 'online' && this.queue.active) {
      this.queue.cancel();
    }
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
    this.syncQueuePillVisibility();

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
    this.syncQueuePillVisibility();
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
    nameInput.addEventListener('input', () => localStorage.setItem('fragside-arena.name', nameInput.value.trim()));

    const roomInput = h('input', {
      id: 'room-code',
      maxlength: '32',
      value: 'arena',
      placeholder: 'room code',
      title: '2-player 1v1 room code · Solo bot-fill warms you up until your opponent joins',
    }) as HTMLInputElement;
    this.roomInputEl = roomInput;

    const inviteBtn = h(
      'button',
      {
        class: 'invite-btn',
        id: 'btn-copy-invite',
        title: 'Copy a shareable 1v1 duel invite link for this room code',
        onclick: () => {
          let code = sanitizeRoomCode(roomInput.value);
          if (!code || code === 'arena') {
            code = `duel-${Math.random().toString(36).slice(2, 6)}`;
            roomInput.value = code;
          }
          const url = `${location.origin}/?room=${encodeURIComponent(code)}`;
          navigator.clipboard?.writeText(url).catch(() => {});
          this.toast(`Invite link copied (${code}) — click 1v1 PRIVATE DUEL to host`);
        },
      },
      'INVITE',
    );

    this.queueTitleEl = h('span', { class: 'mb-title' }, '1v1 MATCHMAKING QUEUE');
    this.queueSubEl = h(
      'span',
      { class: 'mb-sub' },
      'Auto-pairs 2 players into a 128-tick MR12 + OT duel · Warm up while queued',
    );
    this.queueTagEl = h('span', { class: 'tag live' }, 'LIVE');
    this.queueBtnEl = h(
      'button',
      {
        class: 'menu-btn primary',
        id: 'btn-queue-1v1',
        onclick: () => this.toggleQueue1v1(),
      },
      this.queueTitleEl,
      this.queueSubEl,
      this.queueTagEl,
    );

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
          h('div', { class: 'group-label' }, 'ONLINE 1v1'),
          this.queueBtnEl,
          h(
            'div',
            { class: 'online-row' },
            h(
              'button',
              {
                class: 'menu-btn',
                id: 'btn-play-online',
                onclick: () => {
                  const room = sanitizeRoomCode(roomInput.value) || 'arena';
                  roomInput.value = room;
                  this.startSession({
                    kind: 'online',
                    room,
                    name: this.playerName(),
                    primary: this.favoriteWeapon,
                  });
                },
              },
              h('span', { class: 'mb-title' }, '1v1 PRIVATE DUEL'),
              h('span', { class: 'mb-sub' }, '2-player room code · Bot warmup until friend joins'),
            ),
            roomInput,
            inviteBtn,
          ),
        ),

        h(
          'div',
          { class: 'menu-group' },
          h('div', { class: 'group-label' }, 'PRACTICE & TEAM QUEUES'),
          h(
            'button',
            {
              class: 'menu-btn',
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
      h('div', { class: 'menu-foot' }, `FRAGSIDE ARENA · build ${BUILD} · 128-Tick 1v1 Arena · Open-Licensed CC0 / CC-BY 4.0 Assets (CREDITS.md)`),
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
          queue1v1?: number;
          rooms: { roomId: string; players: number; tickRate: number; p99Ms: number }[];
        }) => {
          this.serverQueueWaiting = s.queue1v1 ?? 0;
          if (!this.queue.active && this.queueTagEl) {
            this.queueTagEl.textContent = this.serverQueueWaiting > 0 ? `${this.serverQueueWaiting} WAITING` : 'LIVE';
          }
          const rooms = s.rooms.map(
            (r) => `  ${r.roomId.slice(0, 14).padEnd(14)} ${r.players}/2  ${r.tickRate.toFixed(0)}Hz  p99 ${r.p99Ms.toFixed(2)}ms`,
          );
          el.textContent = [
            `online   ${s.sessions} player(s) · 1v1 queue ${this.serverQueueWaiting}`,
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

function sanitizeRoomCode(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+/, '').slice(0, 32);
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
