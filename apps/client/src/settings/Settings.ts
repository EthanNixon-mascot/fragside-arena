/**
 * Player settings persisted in localStorage. Bindings allow two codes per action so e.g. jump can be
 * both Space and WheelDown. Codes are KeyboardEvent.code values, `Mouse0..4`, `WheelUp`, `WheelDown`.
 */
export type Action =
  | 'forward' | 'back' | 'left' | 'right'
  | 'jump' | 'duck' | 'walk'
  | 'attack' | 'attack2' | 'reload' | 'inspect'
  | 'slot1' | 'slot2' | 'slot3' | 'lastWeapon'
  | 'weaponPick' | 'scoreboard';

export const ACTION_LABELS: Record<Action, string> = {
  forward: 'Move forward',
  back: 'Move back',
  left: 'Strafe left',
  right: 'Strafe right',
  jump: 'Jump',
  duck: 'Crouch',
  walk: 'Walk',
  attack: 'Fire',
  attack2: 'Scope / alt fire',
  reload: 'Reload',
  inspect: 'Inspect weapon',
  slot1: 'Primary weapon',
  slot2: 'Sidearm',
  slot3: 'Knife',
  lastWeapon: 'Last weapon',
  weaponPick: 'Weapon pick menu',
  scoreboard: 'Scoreboard',
};

export type Bindings = Record<Action, [string, string]>;

export const DEFAULT_BINDINGS: Bindings = {
  forward: ['KeyW', ''],
  back: ['KeyS', ''],
  left: ['KeyA', ''],
  right: ['KeyD', ''],
  jump: ['Space', 'WheelDown'],
  duck: ['ControlLeft', ''],
  walk: ['ShiftLeft', ''],
  attack: ['Mouse0', ''],
  attack2: ['Mouse2', ''],
  reload: ['KeyR', ''],
  inspect: ['KeyF', ''],
  slot1: ['Digit1', ''],
  slot2: ['Digit2', ''],
  slot3: ['Digit3', ''],
  lastWeapon: ['KeyQ', ''],
  weaponPick: ['KeyB', ''],
  scoreboard: ['Tab', ''],
};

export interface Settings {
  /** CS-style sensitivity: degrees per count = sensitivity × 0.022. */
  sensitivity: number;
  zoomSensitivity: number;
  invertY: boolean;
  rawInput: boolean;
  /** Vertical FOV in degrees. 73.74° = CS:GO's 90° horizontal at 4:3. */
  fov: number;
  showFps: boolean;
  showNetGraph: boolean;
  masterVolume: number;
  bindings: Bindings;
}

const KEY = 'fragside-arena.settings.v1';

export const DEFAULT_SETTINGS: Settings = {
  sensitivity: 1.5,
  zoomSensitivity: 1.0,
  invertY: false,
  rawInput: true,
  fov: 73.74,
  showFps: true,
  showNetGraph: true,
  masterVolume: 0.7,
  bindings: DEFAULT_BINDINGS,
};

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULT_SETTINGS);
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const bindings = { ...DEFAULT_BINDINGS };
    for (const a of Object.keys(DEFAULT_BINDINGS) as Action[]) {
      const b = parsed.bindings?.[a];
      if (Array.isArray(b) && b.length === 2 && b.every((x) => typeof x === 'string')) bindings[a] = [b[0], b[1]];
    }
    return { ...structuredClone(DEFAULT_SETTINGS), ...parsed, bindings };
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(s: Settings): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}

/** Human-readable label for a binding code. */
export function codeLabel(code: string): string {
  if (!code) return '—';
  const fixed: Record<string, string> = {
    Mouse0: 'MOUSE1', Mouse1: 'MOUSE3', Mouse2: 'MOUSE2', Mouse3: 'MOUSE4', Mouse4: 'MOUSE5',
    WheelUp: 'MWHEELUP', WheelDown: 'MWHEELDOWN', Space: 'SPACE',
    ControlLeft: 'LCTRL', ControlRight: 'RCTRL', ShiftLeft: 'LSHIFT', ShiftRight: 'RSHIFT',
    AltLeft: 'LALT', AltRight: 'RALT', CapsLock: 'CAPSLOCK', Tab: 'TAB', Backquote: '`',
  };
  if (fixed[code]) return fixed[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'KP_' + code.slice(6).toUpperCase();
  return code.toUpperCase();
}
