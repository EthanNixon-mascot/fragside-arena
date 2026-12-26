import { ACTION_LABELS, codeLabel, DEFAULT_SETTINGS, saveSettings, type Action, type Settings } from '../settings/Settings';
import type { Input } from '../input/Input';
import { h } from './dom';

/** Settings overlay (mouse, video, key bindings incl. mouse buttons and wheel). Saves on change. */
export class SettingsPanel {
  readonly el: HTMLElement;
  private bindTable!: HTMLElement;
  onClose: (() => void) | null = null;

  constructor(private readonly settings: Settings, private readonly input: Input, private readonly onChange: () => void) {
    this.el = h('div', { class: 'overlay settings hidden' });
    this.render();
  }

  open(): void {
    this.render();
    this.el.classList.remove('hidden');
  }

  close(): void {
    if (this.input.capturing) return;
    this.el.classList.add('hidden');
    this.onClose?.();
  }

  get isOpen(): boolean {
    return !this.el.classList.contains('hidden');
  }

  private commit(): void {
    saveSettings(this.settings);
    this.input.setBindings(this.settings.bindings);
    this.input.rawInput = this.settings.rawInput;
    this.onChange();
  }

  private render(): void {
    const s = this.settings;
    this.el.replaceChildren(
      h('div', { class: 'panel' },
        h('div', { class: 'panel-head' },
          h('h2', {}, 'SETTINGS'),
          h('button', { class: 'btn ghost', onclick: () => this.close() }, 'CLOSE'),
        ),
        h('div', { class: 'panel-body' },
          h('section', {},
            h('h3', {}, 'Mouse'),
            slider('Sensitivity', s.sensitivity, 0.05, 10, 0.01, (v) => { s.sensitivity = v; this.commit(); }),
            slider('Zoom sensitivity ratio', s.zoomSensitivity, 0.1, 3, 0.01, (v) => { s.zoomSensitivity = v; this.commit(); }),
            toggle('Invert Y', s.invertY, (v) => { s.invertY = v; this.commit(); }),
            toggle('Raw input (unadjusted movement)', s.rawInput, (v) => { s.rawInput = v; this.commit(); }),
            h('p', { class: 'hint' }, 'Sensitivity uses the CS scale (0.022° per count), so your CS / CS2 value carries over. Valorant: multiply by 3.18.'),
            h('h3', {}, 'Video'),
            slider('Field of view (vertical °)', s.fov, 60, 100, 0.01, (v) => { s.fov = v; this.commit(); }),
            toggle('Show FPS', s.showFps, (v) => { s.showFps = v; this.commit(); }),
            toggle('Show net graph', s.showNetGraph, (v) => { s.showNetGraph = v; this.commit(); }),
            h('h3', {}, 'Audio'),
            slider('Master volume', s.masterVolume, 0, 1, 0.01, (v) => { s.masterVolume = v; this.commit(); }),
          ),
          h('section', {},
            h('h3', {}, 'Key bindings'),
            h('p', { class: 'hint' }, 'Click a slot, then press a key, mouse button or scroll the wheel. ESC cancels, BACKSPACE clears.'),
            (this.bindTable = h('div', { class: 'binds' })),
            h('button', {
              class: 'btn ghost small',
              onclick: () => { s.bindings = structuredClone(DEFAULT_SETTINGS.bindings); this.commit(); this.renderBinds(); },
            }, 'RESET BINDINGS'),
          ),
        ),
      ),
    );
    this.renderBinds();
  }

  private renderBinds(): void {
    const rows = (Object.keys(ACTION_LABELS) as Action[]).map((action) =>
      h('div', { class: 'bind-row' },
        h('span', { class: 'bind-label' }, ACTION_LABELS[action]),
        ...[0, 1].map((slot) => {
          const btn = h('button', { class: 'bind-key' }, codeLabel(this.settings.bindings[action][slot]));
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (this.input.capturing) return;
            btn.textContent = 'PRESS A KEY…';
            btn.classList.add('capturing');
            // Defer so this click's own mouseup/mousedown isn't captured as the binding.
            setTimeout(() => this.input.captureNext((code) => {
              if (code === 'Backspace') this.settings.bindings[action][slot] = '';
              else if (code) this.assign(action, slot, code);
              this.commit();
              this.renderBinds();
            }), 0);
          });
          return btn;
        }),
      ),
    );
    this.bindTable.replaceChildren(...rows);
  }

  /** Binds `code` to action/slot, removing it from any other action so one key never does two things. */
  private assign(action: Action, slot: number, code: string): void {
    for (const a of Object.keys(this.settings.bindings) as Action[]) {
      const b = this.settings.bindings[a];
      for (let i = 0; i < 2; i++) if (b[i] === code) b[i] = '';
    }
    this.settings.bindings[action][slot] = code;
  }
}

function slider(label: string, value: number, min: number, max: number, step: number, set: (v: number) => void): HTMLElement {
  const num = h('input', { type: 'number', min: String(min), max: String(max), step: String(step), value: String(value) }) as HTMLInputElement;
  const range = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) }) as HTMLInputElement;
  range.addEventListener('input', () => { num.value = range.value; set(Number(range.value)); });
  num.addEventListener('change', () => {
    const v = Math.max(min, Math.min(max, Number(num.value) || min));
    num.value = String(v);
    range.value = String(v);
    set(v);
  });
  return h('label', { class: 'row' }, h('span', {}, label), range, num);
}

function toggle(label: string, value: boolean, set: (v: boolean) => void): HTMLElement {
  const cb = h('input', { type: 'checkbox' }) as HTMLInputElement;
  cb.checked = value;
  cb.addEventListener('change', () => set(cb.checked));
  return h('label', { class: 'row toggle' }, h('span', {}, label), cb);
}
