import { PICKABLE_WEAPONS, WEAPONS, type WeaponDef, type WeaponId } from '@fragside/shared';
import { h } from './dom';

const WEAPON_ROLES: Record<string, string> = {
  ak47: '1-Tap Headshot · Heavy Rifle',
  m4a1: 'High Cadence · Tight Spray Rifle',
  awm: '1-Shot Body · Dual-Zoom Sniper',
  deagle: 'High-Caliber · Precision Hand Cannon',
  mp5sd: 'Suppressed · Fast Mobility SMG',
};

function penBadge(power: number): string {
  if (power >= 2.4) return `PEN ${power.toFixed(1)} · HEAVY`;
  if (power >= 1.8) return `PEN ${power.toFixed(1)} · MEDIUM`;
  return `PEN ${power.toFixed(1)} · LIGHT`;
}

/** Mini SVG preview of the weapon's deterministic recoil spray pattern (bullet impact path). */
function spraySvg(def: WeaponDef): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 80 86');
  svg.setAttribute('class', 'spray-svg');

  const pat = def.recoil.pattern;
  const pts: string[] = [];
  for (let i = 0; i < pat.length; i++) {
    // yaw > 0 = left -> x decreases; pitch > 0 = up -> y decreases
    const x = 40 - pat[i].yaw * 9.5;
    const y = 76 - pat[i].pitch * 8.2;
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);

    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', x.toFixed(1));
    dot.setAttribute('cy', y.toFixed(1));
    dot.setAttribute('r', i === 0 ? '2.4' : '1.45');
    dot.setAttribute('fill', i === 0 ? '#6cff6c' : '#f2a33a');
    dot.setAttribute('opacity', String(Math.max(0.35, 1 - i / (pat.length * 1.35))));
    svg.appendChild(dot);
  }
  if (pts.length > 1) {
    const poly = document.createElementNS(ns, 'polyline');
    poly.setAttribute('points', pts.join(' '));
    poly.setAttribute('fill', 'none');
    poly.setAttribute('stroke', 'rgba(242,163,58,0.45)');
    poly.setAttribute('stroke-width', '1.2');
    svg.insertBefore(poly, svg.firstChild);
  }
  return svg;
}

/**
 * Per-round / Training weapon selection rack (`B` key).
 * Supports clicking any weapon card or pressing `1`–`5` while open.
 */
export class WeaponPickModal {
  readonly el: HTMLElement;
  private selected: WeaponId = 'ak47';
  private subtitleEl!: HTMLElement;
  private gridEl!: HTMLElement;
  onPick: ((weaponId: WeaponId) => void) | null = null;
  onClose: (() => void) | null = null;

  constructor() {
    this.el = h('div', { class: 'overlay weapon-modal hidden' });
    this.build();
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      if (e.code.startsWith('Digit')) {
        const idx = Number(e.code.slice(5)) - 1;
        if (idx >= 0 && idx < PICKABLE_WEAPONS.length) {
          e.preventDefault();
          this.choose(PICKABLE_WEAPONS[idx]);
        }
      }
    });
  }

  get isOpen(): boolean {
    return !this.el.classList.contains('hidden');
  }

  open(currentPrimary: WeaponId, subtitle: string): void {
    this.selected = currentPrimary;
    this.subtitleEl.textContent = subtitle;
    this.renderCards();
    this.el.classList.remove('hidden');
  }

  close(): void {
    if (!this.isOpen) return;
    this.el.classList.add('hidden');
    this.onClose?.();
  }

  private choose(id: WeaponId): void {
    this.selected = id;
    this.onPick?.(id);
    this.close();
  }

  private build(): void {
    this.subtitleEl = h('span', { class: 'wm-sub' }, 'Select primary weapon · Sidearm & Combat Knife always carried');
    this.gridEl = h('div', { class: 'wm-grid' });
    this.el.replaceChildren(
      h('div', { class: 'panel wm-panel' },
        h('div', { class: 'panel-head' },
          h('div', {},
            h('h2', {}, 'WEAPON LOADOUT'),
            this.subtitleEl,
          ),
          h('button', { class: 'btn ghost', onclick: () => this.close() }, 'CLOSE [B / ESC]'),
        ),
        this.gridEl,
      ),
    );
  }

  private renderCards(): void {
    const cards = PICKABLE_WEAPONS.map((id, i) => {
      const def = WEAPONS[id];
      const active = id === this.selected;
      const card = h(
        'button',
        {
          class: `wm-card${active ? ' active' : ''}`,
          onclick: () => this.choose(id),
        },
        h('div', { class: 'wm-card-top' },
          h('span', { class: 'wm-hotkey' }, `[${i + 1}]`),
          h('span', { class: 'wm-pen' }, penBadge(def.penetrationPower)),
        ),
        h('div', { class: 'wm-name' }, def.name),
        h('div', { class: 'wm-role' }, WEAPON_ROLES[id] ?? 'Tactical Firearm'),
        h('div', { class: 'wm-spray-row' },
          h('div', { class: 'wm-stats' },
            statRow('DMG', String(def.damage), Math.min(1, def.damage / 115)),
            statRow('RPM', String(def.rpm), Math.min(1, def.rpm / 780)),
            statRow('ARMOR', `${Math.round(def.armorPenetration * 100)}%`, def.armorPenetration),
            statRow('SPEED', `${def.moveSpeedUnits} u/s`, def.moveSpeedUnits / 250),
            h('div', { class: 'wm-mag' }, `${def.magSize} / ${def.reserveAmmo} RDS · ${def.automatic ? 'AUTO' : 'SEMI'}`),
          ),
          h('div', { class: 'wm-spray-box' },
            h('div', { class: 'wm-spray-lbl' }, 'SPRAY'),
            spraySvg(def),
          ),
        ),
      );
      return card;
    });
    this.gridEl.replaceChildren(...cards);
  }
}

function statRow(label: string, val: string, frac: number): HTMLElement {
  const fill = h('i', {});
  fill.style.width = `${Math.round(Math.max(0.06, Math.min(1, frac)) * 100)}%`;
  return h('div', { class: 'wm-stat' },
    h('span', { class: 'wm-stat-k' }, label),
    h('div', { class: 'wm-bar' }, fill),
    h('span', { class: 'wm-stat-v' }, val),
  );
}
