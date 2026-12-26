import { Buttons } from '@fragside/shared';
import type { Action, Bindings } from '../settings/Settings';

const BUTTON_FOR: Partial<Record<Action, number>> = {
  forward: Buttons.Forward,
  back: Buttons.Back,
  left: Buttons.Left,
  right: Buttons.Right,
  jump: Buttons.Jump,
  duck: Buttons.Duck,
  walk: Buttons.Walk,
  attack: Buttons.Attack,
  attack2: Buttons.Attack2,
  reload: Buttons.Reload,
  inspect: Buttons.Inspect,
};

type EdgeAction = 'slot1' | 'slot2' | 'slot3' | 'lastWeapon';
const EDGE_ACTIONS: EdgeAction[] = ['slot1', 'slot2', 'slot3', 'lastWeapon'];

/**
 * Raw input → per-tick button masks.
 *
 * Mouse-wheel binds have no "release", so each wheel notch becomes a one-tick pulse followed by at
 * least one released tick. That makes MWHEELDOWN jump behave like a fresh key press every notch
 * (the sim requires a fresh press to jump; no auto-bhop), and no notch is ever lost between ticks.
 */
export class Input {
  private readonly held = new Set<string>();
  private readonly pulses = new Map<Action, number>();
  private readonly pulsedLastTick = new Set<Action>();
  private readonly edges: EdgeAction[] = [];
  private mouseDx = 0;
  private mouseDy = 0;
  private captureCb: ((code: string | null) => void) | null = null;
  private codeToActions = new Map<string, Action[]>();

  /** Gameplay input is accepted only while true (in a match and pointer locked). */
  enabled = false;
  /** Used only by `?dev=nolock` QA mode so canvas clicks & wheel work without pointer lock. */
  allowUnlockedInput = false;
  rawInput = true;
  onLockChange: ((locked: boolean) => void) | null = null;
  onLockError: (() => void) | null = null;
  /** Escape pressed while the pointer is NOT locked (e.g. to close the pause menu). */
  onEscape: (() => void) | null = null;
  onWeaponPick: (() => void) | null = null;
  onScoreboard: ((down: boolean) => void) | null = null;

  constructor(private readonly canvas: HTMLCanvasElement, bindings: Bindings) {
    this.setBindings(bindings);
    this.bind();
  }

  get locked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  setBindings(b: Bindings): void {
    this.codeToActions.clear();
    for (const [action, codes] of Object.entries(b) as [Action, [string, string]][]) {
      for (const c of codes) {
        if (!c) continue;
        const list = this.codeToActions.get(c) ?? [];
        list.push(action);
        this.codeToActions.set(c, list);
      }
    }
  }

  async lock(): Promise<void> {
    if (this.locked) return;
    const el = this.canvas as HTMLCanvasElement & { requestPointerLock(o?: { unadjustedMovement?: boolean }): Promise<void> | void };
    try {
      await el.requestPointerLock(this.rawInput ? { unadjustedMovement: true } : undefined);
    } catch (err) {
      // unadjustedMovement unsupported (e.g. some Linux/Firefox builds) → plain lock.
      if (this.rawInput && (err as DOMException)?.name === 'NotSupportedError') {
        try {
          await el.requestPointerLock();
          return;
        } catch {
          /* fall through */
        }
      }
      this.onLockError?.();
    }
  }

  unlock(): void {
    if (this.locked) document.exitPointerLock();
  }

  /** Captures the next key / mouse button / wheel notch for rebinding. Escape cancels (null). */
  captureNext(cb: (code: string | null) => void): void {
    this.captureCb = cb;
  }

  get capturing(): boolean {
    return this.captureCb !== null;
  }

  consumeMouse(): { dx: number; dy: number } {
    const r = { dx: this.mouseDx, dy: this.mouseDy };
    this.mouseDx = 0;
    this.mouseDy = 0;
    return r;
  }

  consumeEdges(): EdgeAction[] {
    return this.edges.splice(0);
  }

  /** Button mask for the next simulation tick. Call exactly once per tick. */
  sampleButtons(): number {
    if (!this.enabled) {
      this.pulses.clear();
      this.pulsedLastTick.clear();
      return 0;
    }
    let mask = 0;
    for (const code of this.held) {
      for (const a of this.codeToActions.get(code) ?? []) mask |= BUTTON_FOR[a] ?? 0;
    }
    const pulsedNow: Action[] = [];
    for (const [action, count] of this.pulses) {
      if (this.pulsedLastTick.has(action)) continue; // forced release tick between notches
      mask |= BUTTON_FOR[action] ?? 0;
      pulsedNow.push(action);
      if (count <= 1) this.pulses.delete(action);
      else this.pulses.set(action, count - 1);
    }
    this.pulsedLastTick.clear();
    for (const a of pulsedNow) this.pulsedLastTick.add(a);
    return mask;
  }

  clear(): void {
    this.held.clear();
    this.pulses.clear();
    this.pulsedLastTick.clear();
    this.edges.length = 0;
    this.mouseDx = this.mouseDy = 0;
    this.onScoreboard?.(false);
  }

  private press(code: string): void {
    if (this.captureCb) {
      const cb = this.captureCb;
      this.captureCb = null;
      cb(code === 'Escape' ? null : code);
      return;
    }
    if (!this.enabled) return;
    if (this.held.has(code)) return;
    this.held.add(code);
    for (const a of this.codeToActions.get(code) ?? []) this.onAction(a);
  }

  private release(code: string): void {
    if (!this.held.delete(code)) return;
    if (this.codeToActions.get(code)?.includes('scoreboard')) this.onScoreboard?.(false);
  }

  private onAction(a: Action): void {
    if ((EDGE_ACTIONS as string[]).includes(a)) this.edges.push(a as EdgeAction);
    if (a === 'scoreboard') this.onScoreboard?.(true);
    if (a === 'weaponPick') this.onWeaponPick?.();
  }

  private wheel(code: 'WheelUp' | 'WheelDown'): void {
    if (this.captureCb) {
      this.press(code);
      return;
    }
    if (!this.enabled) return;
    for (const a of this.codeToActions.get(code) ?? []) {
      if (BUTTON_FOR[a]) this.pulses.set(a, Math.min(8, (this.pulses.get(a) ?? 0) + 1));
      this.onAction(a);
    }
  }

  private bind(): void {
    document.addEventListener('pointerlockchange', () => {
      if (!this.locked) this.clear();
      this.onLockChange?.(this.locked);
    });
    document.addEventListener('pointerlockerror', () => this.onLockError?.());

    document.addEventListener('mousemove', (e) => {
      if ((!this.locked && !this.allowUnlockedInput) || !this.enabled) return;
      this.mouseDx += e.movementX;
      this.mouseDy += e.movementY;
    });

    window.addEventListener('mousedown', (e) => {
      if (this.captureCb) {
        e.preventDefault();
        this.press(`Mouse${e.button}`);
        return;
      }
      const onCanvas = e.target === this.canvas;
      if (!this.locked && !(this.allowUnlockedInput && this.enabled && onCanvas)) return;
      e.preventDefault();
      this.press(`Mouse${e.button}`);
    });
    window.addEventListener('mouseup', (e) => this.release(`Mouse${e.button}`));
    window.addEventListener('contextmenu', (e) => {
      if (this.locked || this.captureCb || (this.allowUnlockedInput && this.enabled)) e.preventDefault();
    });
    window.addEventListener('auxclick', (e) => {
      if (this.locked) e.preventDefault();
    });

    window.addEventListener(
      'wheel',
      (e) => {
        if (!this.locked && !this.captureCb && !(this.allowUnlockedInput && this.enabled)) return;
        e.preventDefault();
        if (e.deltaY === 0) return;
        this.wheel(e.deltaY > 0 ? 'WheelDown' : 'WheelUp');
      },
      { passive: false },
    );

    window.addEventListener('keydown', (e) => {
      if (this.captureCb) {
        e.preventDefault();
        this.press(e.code);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Escape') {
        if (!this.locked) this.onEscape?.();
        return;
      }
      // Allow weaponPick (KeyB) to close the weapon modal even while unlocked/disabled
      if (!this.enabled && !e.repeat && (this.codeToActions.get(e.code) ?? []).includes('weaponPick')) {
        e.preventDefault();
        this.onWeaponPick?.();
        return;
      }
      if (this.locked) e.preventDefault();
      if (!e.repeat) this.press(e.code);
    });
    window.addEventListener('keyup', (e) => this.release(e.code));
    window.addEventListener('blur', () => this.clear());
  }
}
