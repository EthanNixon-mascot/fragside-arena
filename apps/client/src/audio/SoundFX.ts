import type { WeaponId } from '@fragside/shared';

/**
 * Zero-dependency WebAudio procedural sound synthesizer for Fragside Arena:
 * distinct military weapon reports (unsuppressed cracks, heavy .338/50AE booms, suppressed thwips),
 * tactile hit/headshot/kill confirmation cues, footsteps, jump push-off, and weighted landing thud.
 */
export class SoundFX {
  private ctx: AudioContext | null = null;
  private noiseBuf: AudioBuffer | null = null;
  volume = 0.7;

  private ensure(): AudioContext | null {
    if (this.volume <= 0.001) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.noiseBuf = this.makeNoise(this.ctx);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  private makeNoise(ctx: AudioContext): AudioBuffer {
    const len = ctx.sampleRate * 0.5;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  playShot(weaponId: WeaponId, distanceMeters = 0): void {
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuf) return;
    const atten = distanceMeters <= 0.5 ? 1 : Math.max(0.08, 1 / (1 + distanceMeters * 0.085));
    const gainScale = this.volume * atten;
    if (gainScale < 0.01) return;

    if (weaponId === 'knife') {
      this.noiseBurst(ctx, 2400, 'bandpass', 0.08, 0.22 * gainScale);
      return;
    }

    const suppressed = weaponId === 'mp5sd' || weaponId === 'usp';
    if (suppressed) {
      this.noiseBurst(ctx, 1500, 'bandpass', 0.065, 0.28 * gainScale);
      this.toneDrop(ctx, 230, 80, 0.055, 0.24 * gainScale, 'triangle');
      return;
    }

    if (weaponId === 'awm') {
      this.noiseBurst(ctx, 900, 'lowpass', 0.34, 0.72 * gainScale);
      this.noiseBurst(ctx, 2600, 'bandpass', 0.11, 0.48 * gainScale);
      this.toneDrop(ctx, 165, 34, 0.28, 0.65 * gainScale, 'sawtooth');
      return;
    }

    if (weaponId === 'deagle') {
      this.noiseBurst(ctx, 1200, 'lowpass', 0.22, 0.58 * gainScale);
      this.toneDrop(ctx, 210, 48, 0.17, 0.52 * gainScale, 'sawtooth');
      return;
    }

    const pitch = weaponId === 'ak47' ? 185 : weaponId === 'm4a1' ? 225 : 260;
    const dur = weaponId === 'ak47' ? 0.15 : 0.12;
    this.noiseBurst(ctx, weaponId === 'ak47' ? 1650 : 2100, 'lowpass', dur, 0.46 * gainScale);
    this.toneDrop(ctx, pitch, 55, dur * 0.8, 0.38 * gainScale, 'sawtooth');
  }

  playHitMarker(headshot: boolean, killed: boolean): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const v = this.volume;
    // Crisp high-frequency tick
    this.toneDrop(ctx, headshot ? 2450 : 1650, headshot ? 1950 : 1100, 0.045, 0.32 * v, 'triangle');
    if (headshot) {
      // Metallic helmet dink harmonic
      this.toneDrop(ctx, 3300, 2850, 0.09, 0.28 * v, 'sine');
    }
    if (killed) {
      setTimeout(() => {
        const c2 = this.ensure();
        if (c2) this.toneDrop(c2, 880, 1180, 0.11, 0.26 * v, 'sine');
      }, 38);
    }
  }

  playFootstep(): void {
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuf) return;
    this.noiseBurst(ctx, 380 + Math.random() * 110, 'lowpass', 0.055, 0.14 * this.volume);
  }

  playJump(): void {
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuf) return;
    this.noiseBurst(ctx, 520, 'bandpass', 0.075, 0.16 * this.volume);
    this.toneDrop(ctx, 95, 145, 0.06, 0.12 * this.volume, 'sine');
  }

  playLand(landSpeed: number): void {
    const ctx = this.ensure();
    if (!ctx || !this.noiseBuf) return;
    const power = Math.min(1.3, Math.max(0.3, landSpeed / 7.6));
    this.noiseBurst(ctx, 290, 'lowpass', 0.13, 0.34 * power * this.volume);
    this.toneDrop(ctx, 115, 38, 0.12, 0.38 * power * this.volume, 'sine');
  }

  playReload(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    this.toneDrop(ctx, 1100, 740, 0.035, 0.18 * this.volume, 'square');
  }

  playScope(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    this.toneDrop(ctx, 1450, 1850, 0.03, 0.16 * this.volume, 'sine');
  }

  private noiseBurst(ctx: AudioContext, freq: number, type: BiquadFilterType, dur: number, peak: number): void {
    if (!this.noiseBuf) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(freq, now);
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0001, peak), now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(filter).connect(g).connect(ctx.destination);
    src.start(now);
    src.stop(now + dur + 0.01);
  }

  private toneDrop(ctx: AudioContext, f0: number, f1: number, dur: number, peak: number, oscType: OscillatorType): void {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = oscType;
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0001, peak), now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.01);
  }
}
