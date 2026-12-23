import type {
  AudioInputSource,
  DensityPreset,
  ExternalLyricStyle,
  LensFlareMode,
  VisualTuningParams,
} from '../types/tuning';

interface PerformanceMemory {
  usedJSHeapSize: number;
  jsHeapSizeLimit: number;
}

interface PerformanceWithMemory extends Performance {
  memory?: PerformanceMemory;
}

export interface DiagnosticsSnapshot {
  drawCalls: number;
  geometries: number;
  textures: number;
  width: number;
  height: number;
  pixelRatio: number;
  lensFlareMode: LensFlareMode;
  lyricStyle: ExternalLyricStyle;
  audioSource: AudioInputSource;
  density: DensityPreset;
  fpsCap: VisualTuningParams['fpsCap'];
}

const SAMPLE_CAPACITY = 120;
const REFRESH_INTERVAL_MS = 250;
const MIN_FRAME_MS = 0.25;
const MAX_FRAME_MS = 500;

/**
 * Hidden lightweight real-time load diagnostics overlay (toggled via F9).
 * Strictly zero DOM updates, zero sorting, and zero allocations while hidden.
 */
export class DiagnosticsOverlay {
  private readonly el: HTMLDivElement;
  private readonly samples = new Float32Array(SAMPLE_CAPACITY);
  private readonly scratch = new Float32Array(SAMPLE_CAPACITY);
  private writeIndex = 0;
  private sampleCount = 0;
  private lastFrameMs = 0;
  private lastDomRefreshMs = 0;
  private visible = false;
  private disposed = false;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'sw-diag-overlay';
    this.el.setAttribute('aria-hidden', 'true');
    parent.appendChild(this.el);
  }

  isVisible(): boolean {
    return this.visible;
  }

  toggle(): boolean {
    if (this.disposed) return false;
    this.visible = !this.visible;
    this.el.classList.toggle('is-visible', this.visible);
    this.resetStats();
    if (this.visible) {
      this.el.textContent = 'DIAG  sampling...';
    }
    return this.visible;
  }

  onSleep(): void {
    this.lastFrameMs = 0;
  }

  private resetStats(): void {
    this.writeIndex = 0;
    this.sampleCount = 0;
    this.lastFrameMs = 0;
    this.lastDomRefreshMs = 0;
  }

  recordFrame(nowMs: number, info: DiagnosticsSnapshot): void {
    if (!this.visible || this.disposed) {
      return;
    }

    if (this.lastFrameMs > 0) {
      const frameMs = nowMs - this.lastFrameMs;
      if (frameMs >= MIN_FRAME_MS && frameMs <= MAX_FRAME_MS) {
        this.samples[this.writeIndex] = frameMs;
        this.writeIndex = (this.writeIndex + 1) % SAMPLE_CAPACITY;
        if (this.sampleCount < SAMPLE_CAPACITY) {
          this.sampleCount += 1;
        }
      }
    }
    this.lastFrameMs = nowMs;

    if (this.sampleCount === 0 || nowMs - this.lastDomRefreshMs < REFRESH_INTERVAL_MS) {
      return;
    }
    this.lastDomRefreshMs = nowMs;

    const count = this.sampleCount;
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < count; i += 1) {
      const v = this.samples[i];
      sum += v;
      if (v > peak) peak = v;
      this.scratch[i] = v;
    }

    const avgMs = sum / count;
    const avgFps = 1000 / Math.max(avgMs, 0.001);

    const view = this.scratch.subarray(0, count);
    view.sort();
    const p99Idx = Math.min(count - 1, Math.floor(count * 0.99));
    const p99Ms = view[p99Idx];
    const low1Fps = 1000 / Math.max(p99Ms, 0.001);

    const mem = (performance as PerformanceWithMemory).memory;
    const heapText = mem
      ? `${(mem.usedJSHeapSize / 1048576).toFixed(1)} / ${(mem.jsHeapSizeLimit / 1048576).toFixed(0)} MB`
      : 'N/A';

    const capText = info.fpsCap === 30 ? '30' : 'FREE';
    const dprText = info.pixelRatio.toFixed(info.pixelRatio % 1 === 0 ? 0 : 2);

    this.el.textContent =
      `FPS    ${avgFps.toFixed(1).padStart(5, ' ')}  |  1% LOW ${low1Fps.toFixed(1).padStart(5, ' ')}\n` +
      `FRAME  ${avgMs.toFixed(2).padStart(5, ' ')} ms  |  PEAK ${peak.toFixed(2).padStart(6, ' ')} ms\n` +
      `WEBGL  CALLS ${String(info.drawCalls).padStart(3, ' ')}  |  GEOM ${String(info.geometries).padStart(2, ' ')}  |  TEX ${String(info.textures).padStart(2, ' ')}\n` +
      `HEAP   ${heapText}\n` +
      `${info.width}x${info.height} @${dprText}x  |  FLARE:${info.lensFlareMode.toUpperCase()}  |  LYRIC:${info.lyricStyle.toUpperCase()}\n` +
      `SRC:${info.audioSource.toUpperCase()}  |  DENS:${info.density.toUpperCase()}  |  CAP:${capText}`;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.visible = false;
    this.el.remove();
  }
}
