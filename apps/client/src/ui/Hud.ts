import type { SandboxStats } from '../game/Sandbox';
import type { Settings } from '../settings/Settings';
import { h } from './dom';

/** In-game HUD: crosshair, speed, mode banner, FPS/net graph. */
export class Hud {
  readonly el: HTMLElement;
  private readonly fps: HTMLElement;
  private readonly net: HTMLElement;
  private readonly speed: HTMLElement;
  private readonly banner: HTMLElement;
  private frames = 0;
  private fpsValue = 0;
  private frameTimes: number[] = [];
  private lastFpsAt = performance.now();
  private lastUpdate = 0;

  constructor(private readonly settings: Settings) {
    this.el = h('div', { class: 'hud hidden' },
      h('div', { class: 'crosshair' }, h('i', { class: 'l' }), h('i', { class: 'r' }), h('i', { class: 't' }), h('i', { class: 'b' })),
      (this.banner = h('div', { class: 'hud-banner' })),
      (this.fps = h('div', { class: 'hud-fps' })),
      (this.net = h('pre', { class: 'hud-net' })),
      (this.speed = h('div', { class: 'hud-speed' })),
      h('div', { class: 'hud-help' }, 'ESC — menu'),
    );
  }

  show(on: boolean): void {
    this.el.classList.toggle('hidden', !on);
  }

  frame(dtMs: number, s: SandboxStats): void {
    this.frames++;
    this.frameTimes.push(dtMs);
    const now = performance.now();
    if (now - this.lastFpsAt >= 500) {
      this.fpsValue = (this.frames * 1000) / (now - this.lastFpsAt);
      this.frames = 0;
      this.lastFpsAt = now;
    }
    // DOM writes at ~20 Hz are plenty and keep layout cost out of the frame budget.
    if (now - this.lastUpdate < 50) return;
    this.lastUpdate = now;
    const sorted = this.frameTimes.slice().sort((a, b) => a - b);
    const p99 = sorted[Math.floor(sorted.length * 0.99)] ?? 0;
    this.frameTimes.length = 0;

    this.banner.textContent = s.mode === 'offline' ? 'DEV SANDBOX · OFFLINE' : `DEV SANDBOX · ONLINE · ${s.status}`;
    this.speed.textContent = String(Math.round(s.speedUnits));
    this.fps.classList.toggle('hidden', !this.settings.showFps);
    this.fps.textContent = `${Math.round(this.fpsValue)} FPS  ·  ${p99.toFixed(1)} ms p99`;
    this.net.classList.toggle('hidden', !this.settings.showNetGraph);
    const lines = [`tick   ${s.tick}  @128`];
    if (s.mode === 'online') {
      lines.push(
        `ping   ${Math.round(s.pingMs)} ms`,
        `snap   ${s.snapshotsPerSec}/s  ${s.kbInPerSec.toFixed(1)} KB/s`,
        `pred   ${s.predErrorMm.toFixed(1)} mm err`,
        `others ${s.remotePlayers}`,
      );
    }
    this.net.textContent = lines.join('\n');
  }
}
