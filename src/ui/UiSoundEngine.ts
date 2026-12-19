/**
 * Pure Web Audio API minimalist aviation UI sound synthesizer (AC7/8 aesthetic).
 * Zero external audio assets; all cues are ultra-short (15ms ~ 56ms), cold, restrained.
 */
export class UiSoundEngine {
  private ctx: AudioContext | null = null;
  private enabled = true;
  private disposed = false;
  private lastHoverMs = 0;
  private lastAdjustMs = 0;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  playHover(): void {
    const nowMs = performance.now();
    if (nowMs - this.lastHoverMs < 38) return;
    this.lastHoverMs = nowMs;
    this.playTone(1850, 2200, 0.018, 0.032, 'triangle', 0);
  }

  playTab(): void {
    this.playTone(980, 1080, 0.022, 0.044, 'sine', 0);
    this.playTone(1480, 1580, 0.03, 0.048, 'sine', 0.022);
  }

  playAdjust(): void {
    const nowMs = performance.now();
    if (nowMs - this.lastAdjustMs < 32) return;
    this.lastAdjustMs = nowMs;
    this.playTone(1320, 1500, 0.02, 0.034, 'sine', 0);
  }

  playConfirm(): void {
    this.playTone(1180, 1260, 0.024, 0.048, 'triangle', 0);
    this.playTone(1760, 1840, 0.034, 0.052, 'sine', 0.022);
  }

  playBack(): void {
    this.playTone(1320, 1180, 0.022, 0.042, 'sine', 0);
    this.playTone(920, 860, 0.026, 0.038, 'triangle', 0.02);
  }

  private ensureContext(): AudioContext | null {
    if (this.disposed || !this.enabled) return null;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {
          // Ignore browser autoplay gate
        });
      }
      return this.ctx;
    }
    const win = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctor = win.AudioContext ?? win.webkitAudioContext;
    if (!Ctor) return null;
    try {
      this.ctx = new Ctor();
    } catch {
      return null;
    }
    return this.ctx;
  }

  private playTone(
    freqStart: number,
    freqEnd: number,
    durationSec: number,
    peakGain: number,
    type: OscillatorType,
    delaySec: number
  ): void {
    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== 'running') return;
    try {
      const t0 = ctx.currentTime + delaySec;
      const tEnd = t0 + durationSec;

      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, t0);
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), tEnd);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(peakGain, t0 + 0.0025);
      gain.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(tEnd + 0.004);
    } catch {
      // Silently ignore audio scheduling errors
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {
        // Already closed
      });
    }
  }
}
