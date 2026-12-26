import {
  HitGroup,
  WEAPONS,
  type KillEvent,
  type MatchMode,
  type RoundPhase,
  type TeamIndex,
  type WeaponId,
} from '@fragside/shared';
import type { Settings } from '../settings/Settings';
import { h } from './dom';

export interface HudPlayerRow {
  id: number;
  name: string;
  team: TeamIndex;
  alive: boolean;
  hp: number;
  kills: number;
  deaths: number;
  isBot: boolean;
  isLocal: boolean;
}

export interface HudFrameState {
  mode: MatchMode;
  online: boolean;
  roomLabel: string;
  phase: RoundPhase;
  round: number;
  overtime: number;
  score: [number, number];
  myTeam: TeamIndex;
  timeLeftSec: number;
  alive: boolean;
  hp: number;
  weaponId: WeaponId;
  activeSlot: 1 | 2 | 3;
  primaryId: WeaponId;
  secondaryId: WeaponId;
  ammo: number;
  reserve: number;
  reloadFrac: number | null;
  scoped: boolean;
  scopeLevel: number;
  /** Screen-space pixel offset of the next bullet from screen center (reactive recoil crosshair). */
  recoilOffsetPx: { x: number; y: number };
  /** Dynamic crosshair gap in pixels driven by movement/air/bloom inaccuracy. */
  spreadGapPx: number;
  speedUnits: number;
  tick: number;
  pingMs: number;
  predErrorMm: number;
  snapshotsPerSec: number;
  kbInPerSec: number;
  players: HudPlayerRow[];
}

const HITGROUP_NAMES: Record<HitGroup, string> = {
  [HitGroup.Head]: 'HEADSHOT',
  [HitGroup.Chest]: 'CHEST',
  [HitGroup.Stomach]: 'STOMACH',
  [HitGroup.Arm]: 'ARM',
  [HitGroup.Leg]: 'LEG',
};

/**
 * Full tactical FPS HUD:
 * - Reactive recoil crosshair (follows spray pattern in screen pixels + dynamic spread gap + center anchor dot)
 * - Hit marker (`×`, gold headshot double-tick, crimson kill burst) + damage/wallbang ticker
 * - Dual-zoom AWM sniper scope reticle
 * - Top MR12 / MR3 OT scoreboard & round clock
 * - Killfeed with `[HS]` and `[WB]` badges
 * - Bottom HP/Armor bar, 3-slot weapon inventory, ammo/reload bar, freeze-time weapon prompt, and TAB scoreboard
 */
export class Hud {
  readonly el: HTMLElement;
  private readonly crosshair: HTMLElement;
  private readonly centerDot: HTMLElement;
  private readonly pipL: HTMLElement;
  private readonly pipR: HTMLElement;
  private readonly pipT: HTMLElement;
  private readonly pipB: HTMLElement;
  private readonly hitMarker: HTMLElement;
  private readonly hitTicker: HTMLElement;
  private readonly scopeOverlay: HTMLElement;
  private readonly scopeZoomTag: HTMLElement;

  private readonly scoreMyEl: HTMLElement;
  private readonly scoreEnemyEl: HTMLElement;
  private readonly roundClockEl: HTMLElement;
  private readonly roundLabelEl: HTMLElement;

  private readonly bannerBox: HTMLElement;
  private readonly bannerTitle: HTMLElement;
  private readonly bannerSub: HTMLElement;
  private bannerUntil = 0;

  private readonly buyHintEl: HTMLElement;
  private readonly hpValEl: HTMLElement;
  private readonly hpBarFill: HTMLElement;
  private readonly ammoBigEl: HTMLElement;
  private readonly ammoResEl: HTMLElement;
  private readonly weaponNameEl: HTMLElement;
  private readonly reloadBarWrap: HTMLElement;
  private readonly reloadBarFill: HTMLElement;
  private readonly slotEls: [HTMLElement, HTMLElement, HTMLElement];

  private readonly killfeedEl: HTMLElement;
  private readonly fpsEl: HTMLElement;
  private readonly netEl: HTMLElement;
  private readonly speedEl: HTMLElement;
  private readonly modeTagEl: HTMLElement;
  private readonly scoreboardEl: HTMLElement;

  private hitMarkerUntil = 0;
  private hitTickerUntil = 0;
  private frames = 0;
  private fpsValue = 0;
  private frameTimes: number[] = [];
  private lastFpsAt = performance.now();
  private lastDomUpdate = 0;
  private scoreboardOpen = false;

  onOpenWeaponPick: (() => void) | null = null;

  constructor(private readonly settings: Settings) {
    // Center reference dot (faintly visible when recoil climbs away from center)
    this.centerDot = h('div', { class: 'ch-center-dot' });
    this.pipL = h('i', { class: 'l' });
    this.pipR = h('i', { class: 'r' });
    this.pipT = h('i', { class: 't' });
    this.pipB = h('i', { class: 'b' });
    this.crosshair = h('div', { class: 'crosshair' }, this.pipL, this.pipR, this.pipT, this.pipB);

    this.hitMarker = h(
      'div',
      { class: 'hit-marker hidden' },
      h('i', { class: 'hm-1' }),
      h('i', { class: 'hm-2' }),
      h('i', { class: 'hm-3' }),
      h('i', { class: 'hm-4' }),
    );
    this.hitTicker = h('div', { class: 'hit-ticker hidden' });

    // AWM Sniper Scope Overlay
    this.scopeZoomTag = h('div', { class: 'scope-zoom-tag' }, '2.5×');
    this.scopeOverlay = h(
      'div',
      { class: 'scope-overlay hidden' },
      h('div', { class: 'scope-ring' },
        h('div', { class: 'scope-line-h' }),
        h('div', { class: 'scope-line-v' }),
        h('div', { class: 'scope-mil-dot' }),
        this.scopeZoomTag,
      ),
    );

    // Top Match Score & Timer Bar
    this.scoreMyEl = h('div', { class: 'top-score ally' }, '0');
    this.scoreEnemyEl = h('div', { class: 'top-score enemy' }, '0');
    this.roundClockEl = h('div', { class: 'top-clock' }, '0:05');
    this.roundLabelEl = h('div', { class: 'top-round' }, 'ROUND 1 · MR12');
    const topBar = h(
      'div',
      { class: 'hud-top-match' },
      this.scoreMyEl,
      h('div', { class: 'top-center' }, this.roundClockEl, this.roundLabelEl),
      this.scoreEnemyEl,
    );

    // Center Round / Match Banner
    this.bannerTitle = h('div', { class: 'rb-title' });
    this.bannerSub = h('div', { class: 'rb-sub' });
    this.bannerBox = h('div', { class: 'round-banner hidden' }, this.bannerTitle, this.bannerSub);

    // Freeze-time / Training quick weapon prompt
    this.buyHintEl = h(
      'button',
      {
        class: 'hud-buy-prompt hidden',
        onclick: () => this.onOpenWeaponPick?.(),
      },
      'PRESS [B] — PICK WEAPON LOADOUT',
    );

    // Bottom-left Health + Armor
    this.hpValEl = h('span', { class: 'hp-num' }, '100');
    this.hpBarFill = h('i', {});
    const vitals = h(
      'div',
      { class: 'hud-vitals' },
      h('div', { class: 'vitals-row' },
        h('span', { class: 'vitals-lbl' }, '+ HP'),
        this.hpValEl,
        h('span', { class: 'armor-tag' }, 'KEVLAR + HELM'),
      ),
      h('div', { class: 'hp-bar' }, this.hpBarFill),
    );

    // Bottom-right Weapon Slots + Ammo + Reload Progress
    this.slotEls = [
      h('div', { class: 'wslot' }),
      h('div', { class: 'wslot' }),
      h('div', { class: 'wslot' }),
    ];
    this.ammoBigEl = h('span', { class: 'ammo-mag' }, '30');
    this.ammoResEl = h('span', { class: 'ammo-res' }, '/ 90');
    this.weaponNameEl = h('div', { class: 'ammo-wname' }, 'AK-47');
    this.reloadBarFill = h('i', {});
    this.reloadBarWrap = h('div', { class: 'reload-bar hidden' }, this.reloadBarFill);

    const arsenal = h(
      'div',
      { class: 'hud-arsenal' },
      h('div', { class: 'wslots' }, ...this.slotEls),
      h('div', { class: 'ammo-box' },
        this.weaponNameEl,
        h('div', { class: 'ammo-nums' }, this.ammoBigEl, this.ammoResEl),
        this.reloadBarWrap,
      ),
    );

    this.killfeedEl = h('div', { class: 'hud-killfeed' });
    this.modeTagEl = h('div', { class: 'hud-banner' });
    this.fpsEl = h('div', { class: 'hud-fps' });
    this.netEl = h('pre', { class: 'hud-net' });
    this.speedEl = h('div', { class: 'hud-speed' });
    this.scoreboardEl = h('div', { class: 'hud-scoreboard hidden' });

    this.el = h(
      'div',
      { class: 'hud hidden' },
      this.scopeOverlay,
      this.centerDot,
      this.crosshair,
      this.hitMarker,
      this.hitTicker,
      topBar,
      this.modeTagEl,
      this.fpsEl,
      this.netEl,
      this.killfeedEl,
      this.bannerBox,
      this.buyHintEl,
      this.speedEl,
      vitals,
      arsenal,
      this.scoreboardEl,
      h('div', { class: 'hud-help' }, 'ESC Menu  ·  [B] Weapons  ·  [TAB] Scoreboard'),
    );
  }

  show(on: boolean): void {
    this.el.classList.toggle('hidden', !on);
    if (!on) {
      this.killfeedEl.replaceChildren();
      this.bannerBox.classList.add('hidden');
      this.scoreboardOpen = false;
      this.scoreboardEl.classList.add('hidden');
    }
  }

  setScoreboardOpen(open: boolean): void {
    this.scoreboardOpen = open;
    this.scoreboardEl.classList.toggle('hidden', !open);
  }

  /** Flashes the hit marker & damage/penetration readout on local hits. */
  notifyHit(damage: number, group: HitGroup, wallsPenetrated: number, killed: boolean): void {
    const now = performance.now();
    const hs = group === HitGroup.Head;
    this.hitMarker.classList.remove('hidden', 'hs', 'kill');
    if (hs) this.hitMarker.classList.add('hs');
    if (killed) this.hitMarker.classList.add('kill');
    this.hitMarkerUntil = now + (killed ? 260 : 165);

    const wallTxt = wallsPenetrated > 0 ? ` · ${wallsPenetrated} WALL${wallsPenetrated > 1 ? 'S' : ''}` : '';
    this.hitTicker.textContent = `-${damage} ${HITGROUP_NAMES[group]}${wallTxt}${killed ? ' ✕' : ''}`;
    this.hitTicker.classList.remove('hidden', 'hs', 'kill');
    if (hs) this.hitTicker.classList.add('hs');
    if (killed) this.hitTicker.classList.add('kill');
    this.hitTickerUntil = now + 950;
  }

  pushKill(ev: KillEvent, localId: number): void {
    const badges: string[] = [];
    if (ev.penetrated > 0) badges.push('▮➔WB');
    if (ev.headshot) badges.push('◎HS');
    const row = h(
      'div',
      { class: `kf-row${ev.attackerId === localId ? ' me' : ''}` },
      h('span', { class: 'kf-atk' }, ev.attackerName),
      h('span', { class: 'kf-weap' }, `${WEAPONS[ev.weaponId].name}${badges.length ? ' ' + badges.join(' ') : ''}`),
      h('span', { class: 'kf-vic' }, ev.victimName),
    );
    this.killfeedEl.prepend(row);
    while (this.killfeedEl.children.length > 5) {
      this.killfeedEl.lastElementChild?.remove();
    }
    setTimeout(() => row.remove(), 5500);
  }

  showBanner(title: string, subtitle: string, durationMs = 2600): void {
    this.bannerTitle.textContent = title;
    this.bannerSub.textContent = subtitle;
    this.bannerBox.classList.remove('hidden');
    this.bannerUntil = performance.now() + durationMs;
  }

  frame(dtMs: number, s: HudFrameState): void {
    const now = performance.now();

    // ---- 1. Every-frame zero-latency crosshair & scope transform ----
    this.scopeOverlay.classList.toggle('hidden', !s.scoped);
    this.crosshair.classList.toggle('hidden', s.scoped || !s.alive);

    const rx = s.recoilOffsetPx.x;
    const ry = s.recoilOffsetPx.y;
    const recoilMag = Math.hypot(rx, ry);
    this.crosshair.style.transform = `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0)`;
    this.hitMarker.style.transform = `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0)`;
    this.centerDot.style.opacity = !s.scoped && s.alive && recoilMag > 6 ? String(Math.min(0.7, (recoilMag - 6) / 24)) : '0';

    const gap = Math.max(3, Math.min(46, s.spreadGapPx));
    this.pipL.style.right = `${gap.toFixed(1)}px`;
    this.pipR.style.left = `${gap.toFixed(1)}px`;
    this.pipT.style.bottom = `${gap.toFixed(1)}px`;
    this.pipB.style.top = `${gap.toFixed(1)}px`;

    if (this.hitMarkerUntil > 0 && now >= this.hitMarkerUntil) {
      this.hitMarker.classList.add('hidden');
      this.hitMarkerUntil = 0;
    }
    if (this.hitTickerUntil > 0 && now >= this.hitTickerUntil) {
      this.hitTicker.classList.add('hidden');
      this.hitTickerUntil = 0;
    }
    if (this.bannerUntil > 0 && now >= this.bannerUntil) {
      this.bannerBox.classList.add('hidden');
      this.bannerUntil = 0;
    }

    // ---- 2. Throttled DOM text updates (~25 Hz) ----
    this.frames++;
    this.frameTimes.push(dtMs);
    if (now - this.lastFpsAt >= 500) {
      this.fpsValue = (this.frames * 1000) / (now - this.lastFpsAt);
      this.frames = 0;
      this.lastFpsAt = now;
    }
    if (now - this.lastDomUpdate < 40) return;
    this.lastDomUpdate = now;

    const sorted = this.frameTimes.slice().sort((a, b) => a - b);
    const p99 = sorted[Math.floor(sorted.length * 0.99)] ?? 0;
    this.frameTimes.length = 0;

    if (s.scoped) {
      this.scopeZoomTag.textContent = s.scopeLevel >= 2 ? '6.0×' : '2.2×';
    }

    const myScore = s.score[s.myTeam];
    const enemyScore = s.score[(1 - s.myTeam) as 0 | 1];
    this.scoreMyEl.textContent = String(myScore);
    this.scoreEnemyEl.textContent = String(enemyScore);

    if (s.mode === 'training') {
      this.roundClockEl.textContent = 'RANGE';
      this.roundLabelEl.textContent = 'SPRAY & PENETRATION LAB';
    } else {
      const sec = Math.ceil(s.timeLeftSec);
      const mm = Math.floor(sec / 60);
      const ss = String(sec % 60).padStart(2, '0');
      this.roundClockEl.textContent = `${mm}:${ss}`;
      this.roundClockEl.classList.toggle('freeze', s.phase === 'freeze');
      const ot = s.overtime > 0 ? `OT ${s.overtime}` : 'MR12';
      const phaseTxt = s.phase === 'freeze' ? 'BUY / FREEZE' : s.phase === 'live' ? ot : s.phase.toUpperCase();
      this.roundLabelEl.textContent = `ROUND ${s.round} · ${phaseTxt}`;
    }

    const showBuyHint = s.mode === 'training' || s.phase === 'freeze';
    this.buyHintEl.classList.toggle('hidden', !showBuyHint);
    this.buyHintEl.textContent =
      s.phase === 'freeze'
        ? `FREEZE TIME (${Math.ceil(s.timeLeftSec)}s) — PRESS [B] TO CHANGE WEAPON (${WEAPONS[s.primaryId].name})`
        : `TRAINING — PRESS [B] ANYTIME TO SWITCH WEAPON (${WEAPONS[s.primaryId].name})`;

    // Health
    this.hpValEl.textContent = String(s.hp);
    this.hpBarFill.style.width = `${Math.max(0, Math.min(100, s.hp))}%`;
    this.hpBarFill.classList.toggle('low', s.hp <= 30);

    // Weapon slots + Ammo
    const slotDefs: [1 | 2 | 3, WeaponId][] = [
      [1, s.primaryId],
      [2, s.secondaryId],
      [3, 'knife'],
    ];
    for (let i = 0; i < 3; i++) {
      const [num, wid] = slotDefs[i];
      const el = this.slotEls[i];
      el.className = `wslot${s.activeSlot === num ? ' active' : ''}`;
      el.textContent = `[${num}] ${WEAPONS[wid].name}`;
    }

    const wDef = WEAPONS[s.weaponId];
    this.weaponNameEl.textContent = `${wDef.name}  ·  PEN ${wDef.penetrationPower.toFixed(1)}`;
    if (wDef.slot === 'melee') {
      this.ammoBigEl.textContent = '—';
      this.ammoResEl.textContent = 'MELEE';
      this.reloadBarWrap.classList.add('hidden');
    } else {
      this.ammoBigEl.textContent = String(s.ammo);
      this.ammoResEl.textContent = `/ ${s.reserve}`;
      this.ammoBigEl.classList.toggle('low', s.ammo <= Math.ceil(wDef.magSize * 0.25));
      if (s.reloadFrac !== null) {
        this.reloadBarWrap.classList.remove('hidden');
        this.reloadBarFill.style.width = `${Math.round(s.reloadFrac * 100)}%`;
      } else {
        this.reloadBarWrap.classList.add('hidden');
      }
    }

    this.modeTagEl.textContent = s.online
      ? `ONLINE 1v1 · ${s.roomLabel}`
      : s.mode === 'training'
        ? 'TRAINING RANGE · MULTI-BOT & SPRAY LAB'
        : `VS BOT · 1v1 MR12 (${s.roomLabel})`;

    this.speedEl.textContent = `${Math.round(s.speedUnits)} u/s`;
    this.fpsEl.classList.toggle('hidden', !this.settings.showFps);
    this.fpsEl.textContent = `${Math.round(this.fpsValue)} FPS · ${p99.toFixed(1)} ms p99`;

    this.netEl.classList.toggle('hidden', !this.settings.showNetGraph);
    const netLines = [`tick  ${s.tick} @128`];
    if (s.online) {
      netLines.push(
        `ping  ${Math.round(s.pingMs)} ms`,
        `snap  ${s.snapshotsPerSec}/s  ${s.kbInPerSec.toFixed(1)} KB/s`,
        `pred  ${s.predErrorMm.toFixed(1)} mm`,
      );
    }
    this.netEl.textContent = netLines.join('\n');

    if (this.scoreboardOpen) {
      this.renderScoreboard(s);
    }
  }

  private renderScoreboard(s: HudFrameState): void {
    const rows = s.players
      .slice()
      .sort((a, b) => a.team - b.team || b.kills - a.kills)
      .map((p) =>
        h(
          'div',
          { class: `sb-row${p.isLocal ? ' me' : ''}${!p.alive ? ' dead' : ''}` },
          h('span', { class: `sb-team t${p.team}` }, p.team === s.myTeam ? 'ALLY' : 'OPFOR'),
          h('span', { class: 'sb-name' }, p.name),
          h('span', {}, p.alive ? `${p.hp} HP` : 'DEAD'),
          h('span', {}, String(p.kills)),
          h('span', {}, String(p.deaths)),
        ),
      );
    this.scoreboardEl.replaceChildren(
      h('div', { class: 'sb-head' },
        h('span', {}, 'TEAM'),
        h('span', {}, 'OPERATOR'),
        h('span', {}, 'STATUS'),
        h('span', {}, 'K'),
        h('span', {}, 'D'),
      ),
      ...rows,
    );
  }
}
