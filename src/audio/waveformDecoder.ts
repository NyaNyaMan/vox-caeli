export const DEFAULT_WAVEFORM_BARS = 72;

function createFallbackWaveform(barCount: number): Float32Array {
  const out = new Float32Array(barCount);
  for (let i = 0; i < barCount; i += 1) {
    const t = barCount > 1 ? i / (barCount - 1) : 0.5;
    out[i] = 0.16 + 0.14 * Math.sin(t * Math.PI);
  }
  return out;
}

async function decodeRawBufferToWaveform(
  raw: ArrayBuffer,
  barCount: number,
  signal?: AbortSignal
): Promise<Float32Array> {
  if (signal?.aborted) {
    return createFallbackWaveform(barCount);
  }

  let decodeCtx: AudioContext | null = null;
  try {
    const audioWindow = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctor = audioWindow.AudioContext ?? audioWindow.webkitAudioContext;
    if (!Ctor) {
      return createFallbackWaveform(barCount);
    }

    decodeCtx = new Ctor();
    const audioBuffer = await decodeCtx.decodeAudioData(raw.slice(0));
    if (signal?.aborted) {
      return createFallbackWaveform(barCount);
    }

    const channels = audioBuffer.numberOfChannels;
    const totalSamples = audioBuffer.length;
    if (totalSamples === 0 || channels === 0) {
      return createFallbackWaveform(barCount);
    }

    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = channels > 1 ? audioBuffer.getChannelData(1) : null;
    const bucketSize = Math.max(1, Math.floor(totalSamples / barCount));
    const rawPeaks = new Float32Array(barCount);
    let maxVal = 0.0001;

    for (let i = 0; i < barCount; i += 1) {
      const start = i * bucketSize;
      const end = i === barCount - 1 ? totalSamples : Math.min(totalSamples, start + bucketSize);
      const stride = Math.max(1, Math.floor((end - start) / 600));
      let sumSq = 0;
      let peak = 0;
      let count = 0;

      for (let s = start; s < end; s += stride) {
        const sample = ch1 ? (ch0[s] + ch1[s]) * 0.5 : ch0[s];
        const abs = Math.abs(sample);
        if (abs > peak) peak = abs;
        sumSq += sample * sample;
        count += 1;
      }

      const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
      const combined = rms * 0.62 + peak * 0.38;
      rawPeaks[i] = combined;
      if (combined > maxVal) maxVal = combined;
    }

    const normalized = new Float32Array(barCount);
    for (let i = 0; i < barCount; i += 1) {
      const rel = rawPeaks[i] / maxVal;
      normalized[i] = 0.1 + 0.9 * Math.pow(Math.min(1, Math.max(0, rel)), 0.82);
    }
    return normalized;
  } catch {
    return createFallbackWaveform(barCount);
  } finally {
    if (decodeCtx) {
      void decodeCtx.close().catch(() => {
        // 忽略关闭异常
      });
    }
  }
}

/**
 * 异步解码本地 File 整曲包络峰值，供静态柱状波形进度条渲染。
 */
export async function decodeTrackWaveform(
  file: File,
  barCount = DEFAULT_WAVEFORM_BARS,
  signal?: AbortSignal
): Promise<Float32Array> {
  if (signal?.aborted) {
    return createFallbackWaveform(barCount);
  }
  try {
    const raw = await file.arrayBuffer();
    return await decodeRawBufferToWaveform(raw, barCount, signal);
  } catch {
    return createFallbackWaveform(barCount);
  }
}

/**
 * 异步通过 assetProtocol 流 URL 拉取并解码整曲包络峰值（零 Base64 IPC）。
 */
export async function decodeTrackWaveformFromUri(
  uri: string,
  barCount = DEFAULT_WAVEFORM_BARS,
  signal?: AbortSignal
): Promise<Float32Array> {
  if (signal?.aborted) {
    return createFallbackWaveform(barCount);
  }
  try {
    const resp = await fetch(uri, { signal });
    if (!resp.ok) {
      return createFallbackWaveform(barCount);
    }
    const raw = await resp.arrayBuffer();
    return await decodeRawBufferToWaveform(raw, barCount, signal);
  } catch {
    return createFallbackWaveform(barCount);
  }
}
