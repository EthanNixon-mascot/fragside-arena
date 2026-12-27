import type { WeaponId } from '@fragside/shared';
import { ASSETS, type SampleShotKind } from '../render/AssetRegistry';

interface BusGraph {
  dry: GainNode;
  reverbSend: GainNode;
  master: GainNode;
}

/**
 * Hybrid acoustic + 5-layer procedural WebAudio firearms & tactical foley engine.
 *
 * Blends live-recorded CC0 1.0 firearm transients (The Free Firearms SFX Library) with 5-layer
 * physical synthesis (sub-bass chest thump, waveshaped powder body, supersonic crack, mechanical
 * steel bolt reciprocation, and stereo concrete-courtyard ConvolverNode reverb + brass clinks).
 */
export class SoundFX {
  private ctx: AudioContext | null = null;
  private whiteBuf: AudioBuffer | null = null;
  private brownBuf: AudioBuffer | null = null;
  private driveCurve: Float32Array<ArrayBuffer> | null = null;
  private bus: BusGraph | null = null;
  private readonly sampleBufs: Partial<Record<SampleShotKind, AudioBuffer>> = {};
  private samplesDecoding = false;
  volume = 0.7;

  private ensure(): AudioContext | null {
    if (this.volume <= 0.001) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      const ctx = (this.ctx = new AC());
      this.whiteBuf = this.makeWhiteNoise(ctx);
      this.brownBuf = this.makeBrownNoise(ctx);
      this.driveCurve = this.makeSaturationCurve(3.4);
      this.bus = this.buildMasterBus(ctx);
    }
    if (!this.samplesDecoding && ASSETS.loaded) {
      this.samplesDecoding = true;
      void this.decodeLoadedSamples(this.ctx);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    if (this.bus) this.bus.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    return this.ctx;
  }

  private async decodeLoadedSamples(ctx: AudioContext): Promise<void> {
    const kinds: SampleShotKind[] = ['ak47', 'm4a1', 'sniper', 'pistol'];
    await Promise.all(
      kinds.map(async (k) => {
        const raw = ASSETS.audioRaw[k];
        if (!raw) return;
        try {
          this.sampleBufs[k] = await ctx.decodeAudioData(raw.slice(0));
        } catch {
          // Ignore decode failures in restricted headless environments
        }
      }),
    );
  }

  private buildMasterBus(ctx: AudioContext): BusGraph {
    const master = ctx.createGain();
    master.gain.value = this.volume;

    // Punchy broadcast/FPS limiter-compressor so low-end thump hits hard without digital clipping
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 8;
    comp.ratio.value = 5;
    comp.attack.value = 0.002;
    comp.release.value = 0.14;

    const dry = ctx.createGain();
    dry.gain.value = 1.0;

    // Procedural stereo concrete-arena impulse response (early wall slapbacks + 0.68 s diffuse tail)
    const convolver = ctx.createConvolver();
    convolver.buffer = this.makeArenaImpulse(ctx, 0.72);
    const reverbSend = ctx.createGain();
    reverbSend.gain.value = 0.34;
    const reverbTone = ctx.createBiquadFilter();
    reverbTone.type = 'lowpass';
    reverbTone.frequency.value = 2600;

    dry.connect(comp);
    reverbSend.connect(convolver).connect(reverbTone).connect(comp);
    comp.connect(master).connect(ctx.destination);
    return { dry, reverbSend, master };
  }

  private makeWhiteNoise(ctx: AudioContext): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * 0.8);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  /** Integrated brown/pink-ish low-frequency rumble buffer for deep powder-blast body. */
  private makeBrownNoise(ctx: AudioContext): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * 0.8);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.045 * white) / 1.045;
      d[i] = Math.max(-1, Math.min(1, last * 3.2));
    }
    return buf;
  }

  private makeSaturationCurve(amount: number): Float32Array<ArrayBuffer> {
    const n = 512;
    const curve = new Float32Array(new ArrayBuffer(n * 4));
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = Math.tanh(x * amount) / Math.tanh(amount);
    }
    return curve;
  }

  private makeArenaImpulse(ctx: AudioContext, seconds: number): AudioBuffer {
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buf = ctx.createBuffer(2, len, sr);
    // Distinct concrete courtyard early slapback taps (14 ms, 29 ms, 47 ms, 71 ms)
    const earlyMs = [14, 29, 47, 71, 98];
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        // Fast initial build (3 ms), smooth exponential courtyard decay
        const env = Math.min(1, t / 0.004) * Math.exp(-t * 5.4);
        d[i] = (Math.random() * 2 - 1) * env * 0.48;
      }
      for (let k = 0; k < earlyMs.length; k++) {
        const idx = Math.floor(((earlyMs[k] + ch * 3.5) / 1000) * sr);
        const burst = Math.floor(0.004 * sr);
        const amp = 0.55 / (1 + k * 0.45);
        for (let b = 0; b < burst && idx + b < len; b++) {
          d[idx + b] += (Math.random() * 2 - 1) * amp * (1 - b / burst);
        }
      }
    }
    return buf;
  }

  playShot(weaponId: WeaponId, distanceMeters = 0): void {
    const ctx = this.ensure();
    if (!ctx || !this.bus || !this.whiteBuf || !this.brownBuf) return;

    const isLocal = distanceMeters <= 0.5;
    const dryAtten = isLocal ? 1.0 : Math.max(0.06, 1 / (1 + distanceMeters * 0.095));
    // Distant shots keep proportionally more arena reverb reflection for spatial depth!
    const wetAtten = isLocal ? 0.85 : Math.max(0.12, 1.15 / (1 + distanceMeters * 0.05));
    if (dryAtten < 0.02 && wetAtten < 0.02) return;

    const detune = 1 + (Math.random() - 0.5) * 0.055;

    if (weaponId === 'knife') {
      this.filteredNoise(ctx, this.whiteBuf, 2100 * detune, 1.4, 'bandpass', 0.004, 0.085, 0.28 * dryAtten, 0.08 * wetAtten, false);
      this.pitchPunch(ctx, 340 * detune, 120, 0.055, 0.14 * dryAtten, 'triangle');
      return;
    }

    // Layer 0: Live-recorded CC0 1.0 firearm acoustic transient + deep physical sub-bass chest thump
    this.playAcousticSample(ctx, weaponId, detune, dryAtten, wetAtten, distanceMeters);
    const subWeight =
      weaponId === 'awm' ? 1.15 : weaponId === 'deagle' ? 0.92 : weaponId === 'ak47' ? 0.80 : weaponId === 'm4a1' ? 0.72 : 0.54;
    this.pitchPunch(ctx, 82 * detune, 28, 0.145, subWeight * dryAtten, 'sine');

    switch (weaponId) {
      case 'ak47': {
        // Heavy 7.62×39mm: deep sub-chest slam + woody mid-low saturated bark + sharp muzzle crack + AK steel bolt carrier clack
        this.pitchPunch(ctx, 155 * detune, 36, 0.145, 0.92 * dryAtten, 'sine');
        this.pitchPunch(ctx, 250 * detune, 62, 0.095, 0.58 * dryAtten, 'triangle');
        this.filteredNoise(ctx, this.brownBuf, 440 * detune, 0.85, 'lowpass', 0.001, 0.25, 0.98 * dryAtten, 0.88 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 1450 * detune, 0.9, 'bandpass', 0.001, 0.11, 0.65 * dryAtten, 0.74 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 3900 * detune, 1.2, 'bandpass', 0.0005, 0.024, 0.60 * dryAtten, 0.45 * wetAtten, false);
        if (isLocal) {
          this.mechBoltClack(ctx, 0.028, 1780 * detune, 0.30);
          this.brassClink(ctx, 0.34 + Math.random() * 0.08);
        }
        break;
      }
      case 'm4a1': {
        // High-pressure 5.56×45mm: tight chest punch + crisp upper-mid snap + clean buffer-spring bolt click
        this.pitchPunch(ctx, 175 * detune, 40, 0.125, 0.82 * dryAtten, 'sine');
        this.pitchPunch(ctx, 310 * detune, 76, 0.08, 0.50 * dryAtten, 'triangle');
        this.filteredNoise(ctx, this.brownBuf, 560 * detune, 0.9, 'lowpass', 0.001, 0.21, 0.88 * dryAtten, 0.78 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 1950 * detune, 1.0, 'bandpass', 0.001, 0.095, 0.62 * dryAtten, 0.68 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 4600 * detune, 1.3, 'bandpass', 0.0005, 0.020, 0.58 * dryAtten, 0.40 * wetAtten, false);
        if (isLocal) {
          this.mechBoltClack(ctx, 0.024, 2180 * detune, 0.27);
          this.brassClink(ctx, 0.32 + Math.random() * 0.08);
        }
        break;
      }
      case 'awm': {
        // Thunderous .338 Lapua Magnum: seismic sub-bass boom + saturated cannon roar + long courtyard reverb tail + bolt rack
        this.pitchPunch(ctx, 138 * detune, 26, 0.32, 1.15 * dryAtten, 'sine');
        this.pitchPunch(ctx, 220 * detune, 44, 0.22, 0.80 * dryAtten, 'sawtooth');
        this.filteredNoise(ctx, this.brownBuf, 380 * detune, 0.8, 'lowpass', 0.001, 0.48, 1.22 * dryAtten, 1.38 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 1300 * detune, 0.75, 'bandpass', 0.001, 0.24, 0.85 * dryAtten, 1.25 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 3600 * detune, 1.1, 'bandpass', 0.0005, 0.035, 0.74 * dryAtten, 0.85 * wetAtten, false);
        if (isLocal) {
          // Bolt-action cycle click-clack after shot
          this.mechBoltClack(ctx, 0.36, 1580, 0.30);
          this.mechBoltClack(ctx, 0.54, 2050, 0.32);
          this.brassClink(ctx, 0.62);
        }
        break;
      }
      case 'deagle': {
        // .50 Action Express hand cannon: heavy low-mid punch + metallic slide slam + big room slapback
        this.pitchPunch(ctx, 162 * detune, 34, 0.20, 1.0 * dryAtten, 'sine');
        this.pitchPunch(ctx, 265 * detune, 54, 0.13, 0.65 * dryAtten, 'sawtooth');
        this.filteredNoise(ctx, this.brownBuf, 490 * detune, 0.85, 'lowpass', 0.001, 0.32, 1.05 * dryAtten, 1.08 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 1700 * detune, 0.9, 'bandpass', 0.001, 0.15, 0.72 * dryAtten, 0.92 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 4200 * detune, 1.2, 'bandpass', 0.0005, 0.025, 0.64 * dryAtten, 0.60 * wetAtten, false);
        if (isLocal) {
          this.mechBoltClack(ctx, 0.034, 1680 * detune, 0.32);
          this.brassClink(ctx, 0.38);
        }
        break;
      }
      case 'mp5sd': {
        // Integrally suppressed 9mm: punchy sub-thump + baffled gas chuff + crisp HK roller-bolt clack (low room tail)
        this.pitchPunch(ctx, 168 * detune, 52, 0.078, 0.56 * dryAtten, 'sine');
        this.filteredNoise(ctx, this.brownBuf, 620 * detune, 1.1, 'lowpass', 0.001, 0.09, 0.55 * dryAtten, 0.22 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 1650 * detune, 1.5, 'bandpass', 0.001, 0.058, 0.42 * dryAtten, 0.18 * wetAtten, false);
        if (isLocal) {
          this.mechBoltClack(ctx, 0.020, 2650 * detune, 0.24);
        }
        break;
      }
      case 'usp': {
        // Suppressed .45 ACP tactical pistol: meaty sub-thud + tight suppressor gas hiss + slide lock clack
        this.pitchPunch(ctx, 158 * detune, 48, 0.092, 0.62 * dryAtten, 'sine');
        this.filteredNoise(ctx, this.brownBuf, 580 * detune, 1.0, 'lowpass', 0.001, 0.105, 0.60 * dryAtten, 0.26 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 1850 * detune, 1.4, 'bandpass', 0.001, 0.062, 0.45 * dryAtten, 0.20 * wetAtten, false);
        if (isLocal) {
          this.mechBoltClack(ctx, 0.024, 2480 * detune, 0.25);
          this.brassClink(ctx, 0.35);
        }
        break;
      }
      case 'glock': {
        // Unsuppressed 9×19mm service pistol: snappy mid punch + sharp crack + room echo
        this.pitchPunch(ctx, 190 * detune, 54, 0.095, 0.64 * dryAtten, 'sine');
        this.filteredNoise(ctx, this.brownBuf, 680 * detune, 0.9, 'lowpass', 0.001, 0.15, 0.72 * dryAtten, 0.65 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 2350 * detune, 1.1, 'bandpass', 0.0005, 0.075, 0.56 * dryAtten, 0.58 * wetAtten, true);
        this.filteredNoise(ctx, this.whiteBuf, 4900 * detune, 1.4, 'bandpass', 0.0005, 0.018, 0.48 * dryAtten, 0.35 * wetAtten, false);
        if (isLocal) {
          this.mechBoltClack(ctx, 0.022, 2750 * detune, 0.20);
          this.brassClink(ctx, 0.33);
        }
        break;
      }
    }
  }

  private playAcousticSample(
    ctx: AudioContext,
    weaponId: WeaponId,
    detune: number,
    dryAtten: number,
    wetAtten: number,
    distanceMeters: number,
  ): void {
    if (!this.bus) return;
    const map: Partial<Record<WeaponId, { kind: SampleShotKind; rate: number; gain: number; lpHz: number }>> = {
      ak47: { kind: 'ak47', rate: 1.0, gain: 0.72, lpHz: 11000 },
      m4a1: { kind: 'm4a1', rate: 1.02, gain: 0.68, lpHz: 12000 },
      awm: { kind: 'sniper', rate: 0.90, gain: 0.92, lpHz: 11000 },
      deagle: { kind: 'sniper', rate: 1.18, gain: 0.78, lpHz: 10500 },
      mp5sd: { kind: 'm4a1', rate: 1.16, gain: 0.32, lpHz: 1850 },
      usp: { kind: 'pistol', rate: 1.04, gain: 0.34, lpHz: 1950 },
      glock: { kind: 'pistol', rate: 1.08, gain: 0.66, lpHz: 10500 },
    };
    const cfg = map[weaponId];
    if (!cfg) return;
    const buf = this.sampleBufs[cfg.kind];
    if (!buf) return;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = cfg.rate * detune;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    const distCutoff = distanceMeters > 1 ? Math.max(900, 12000 / (1 + distanceMeters * 0.08)) : 16000;
    lp.frequency.value = Math.min(cfg.lpHz, distCutoff);

    const dryG = ctx.createGain();
    dryG.gain.value = cfg.gain * dryAtten;
    const wetG = ctx.createGain();
    wetG.gain.value = cfg.gain * 0.55 * wetAtten;

    src.connect(lp);
    lp.connect(dryG).connect(this.bus.dry);
    lp.connect(wetG).connect(this.bus.reverbSend);
    src.start(ctx.currentTime);
  }

  playHitMarker(headshot: boolean, killed: boolean): void {
    const ctx = this.ensure();
    if (!ctx || !this.bus) return;
    // Tactile meaty body thud + crisp upper tick
    this.pitchPunch(ctx, headshot ? 2550 : 1720, headshot ? 1980 : 1120, 0.048, 0.34, 'triangle');
    this.pitchPunch(ctx, 180, 68, 0.045, 0.24, 'sine');
    if (headshot) {
      // Classic CS helmet metallic dink dual-harmonic
      this.pitchPunch(ctx, 3180, 2940, 0.11, 0.32, 'sine');
      this.pitchPunch(ctx, 4620, 4280, 0.075, 0.18, 'sine');
    }
    if (killed) {
      this.delayedTone(ctx, 0.036, 780, 1160, 0.12, 0.28, 'sine');
    }
  }

  playFootstep(): void {
    const ctx = this.ensure();
    if (!ctx || !this.brownBuf || !this.whiteBuf) return;
    const p = 0.92 + Math.random() * 0.18;
    this.pitchPunch(ctx, 96 * p, 42, 0.05, 0.18, 'sine');
    this.filteredNoise(ctx, this.brownBuf, 420 * p, 1.0, 'lowpass', 0.003, 0.065, 0.18, 0.06, false);
  }

  playJump(): void {
    const ctx = this.ensure();
    if (!ctx || !this.whiteBuf) return;
    this.filteredNoise(ctx, this.whiteBuf, 540, 1.1, 'bandpass', 0.005, 0.08, 0.18, 0.05, false);
    this.pitchPunch(ctx, 92, 148, 0.065, 0.16, 'sine');
  }

  playLand(landSpeed: number): void {
    const ctx = this.ensure();
    if (!ctx || !this.brownBuf) return;
    const power = Math.min(1.35, Math.max(0.32, landSpeed / 7.5));
    // Heavy boot + gear landing thud
    this.pitchPunch(ctx, 118, 34, 0.145, 0.48 * power, 'sine');
    this.filteredNoise(ctx, this.brownBuf, 320, 0.9, 'lowpass', 0.002, 0.15, 0.42 * power, 0.16 * power, true);
  }

  playReload(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    // Mag release click + polymer/steel slide-out
    this.mechBoltClack(ctx, 0.0, 1350, 0.22);
    this.mechBoltClack(ctx, 0.08, 920, 0.18);
  }

  playScope(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    this.pitchPunch(ctx, 1480, 1920, 0.032, 0.18, 'sine');
  }

  // ---------- Low-level synthesis building blocks ----------

  private filteredNoise(
    ctx: AudioContext,
    buffer: AudioBuffer,
    freq: number,
    q: number,
    type: BiquadFilterType,
    attack: number,
    dur: number,
    dryPeak: number,
    wetPeak: number,
    saturate: boolean,
  ): void {
    if (!this.bus) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    // Randomize buffer offset so consecutive shots never phase-comb identically
    const offset = Math.random() * Math.max(0.01, buffer.duration - dur - 0.05);

    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(freq, now);
    filter.Q.setValueAtTime(q, now);
    if (type === 'lowpass') {
      filter.frequency.exponentialRampToValueAtTime(Math.max(90, freq * 0.32), now + dur);
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(1.0, now + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, now + attack + dur);

    let tailNode: AudioNode = filter;
    if (saturate && this.driveCurve) {
      const shaper = ctx.createWaveShaper();
      shaper.curve = this.driveCurve;
      filter.connect(shaper);
      tailNode = shaper;
    }
    src.connect(filter);
    tailNode.connect(env);

    if (dryPeak > 0.001) {
      const dg = ctx.createGain();
      dg.gain.value = dryPeak;
      env.connect(dg).connect(this.bus.dry);
    }
    if (wetPeak > 0.001) {
      const wg = ctx.createGain();
      wg.gain.value = wetPeak;
      env.connect(wg).connect(this.bus.reverbSend);
    }

    src.start(now, offset, attack + dur + 0.02);
  }

  private pitchPunch(ctx: AudioContext, f0: number, f1: number, dur: number, peak: number, oscType: OscillatorType): void {
    if (!this.bus || peak <= 0.001) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = oscType;
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(22, f1), now + dur);

    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0001, peak), now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(g).connect(this.bus.dry);
    osc.start(now);
    osc.stop(now + dur + 0.015);
  }

  private mechBoltClack(ctx: AudioContext, delaySec: number, centerHz: number, peak: number): void {
    if (!this.bus || !this.whiteBuf) return;
    const t0 = ctx.currentTime + delaySec;
    const src = ctx.createBufferSource();
    src.buffer = this.whiteBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(centerHz, t0);
    bp.Q.setValueAtTime(4.5, t0);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.036);

    src.connect(bp).connect(g).connect(this.bus.dry);
    src.start(t0, Math.random() * 0.3, 0.05);
  }

  private brassClink(ctx: AudioContext, delaySec: number): void {
    if (!this.bus) return;
    for (let bounce = 0; bounce < 2; bounce++) {
      const t0 = ctx.currentTime + delaySec + bounce * 0.075;
      const amp = bounce === 0 ? 0.055 : 0.028;
      for (const freq of [4850, 6320]) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq * (0.97 + Math.random() * 0.06), t0);
        const g = ctx.createGain();
        g.gain.setValueAtTime(amp, t0);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.042);
        osc.connect(g).connect(this.bus.dry);
        osc.start(t0);
        osc.stop(t0 + 0.05);
      }
    }
  }

  private delayedTone(
    ctx: AudioContext,
    delaySec: number,
    f0: number,
    f1: number,
    dur: number,
    peak: number,
    oscType: OscillatorType,
  ): void {
    if (!this.bus) return;
    const t0 = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    osc.type = oscType;
    osc.frequency.setValueAtTime(f0, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0001, peak), t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.bus.dry);
    osc.start(t0);
    osc.stop(t0 + dur + 0.015);
  }
}
