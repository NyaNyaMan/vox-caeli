uniform vec3 uDatumColor;
uniform vec3 uValleyColor;
uniform vec3 uSlopeColor;
uniform vec3 uPeakColor;
uniform float uHeightFloor;
uniform float uHeightCeiling;
uniform float uRgbSaturation;
uniform float uMusicColorReact;
uniform float uColorFlowPhase;
uniform float uPoolIntensity;
uniform float uWaveColorPulse;
uniform float uBeatFlashGain;
uniform float uValleyDimming;
uniform float uBassPulse;
uniform float uMidEnergy;
uniform float uHighSpark;
uniform float uPoolTime;
uniform float uLowerOpacity;
uniform float uFogStart;
uniform float uFogDensity;
uniform float uBloomThreshold;

varying vec2 vWorldXZ;
varying float vViewDist;
varying float vHeightNorm;
varying float vXNorm;
varying float vZNorm;
varying float vBass;
varying float vMidHigh;
varying float vRowHue;
varying float vBokeh;

vec3 applySaturation(vec3 color, float sat) {
  float lum = dot(color, vec3(0.2126, 0.7152, 0.0722));
  return max(vec3(0.0), mix(vec3(lum), color, sat));
}

void main() {
  vec2 pc = gl_PointCoord - 0.5;
  float r = length(pc) * 2.0;
  if (r > 1.0) discard;

  float edge = mix(0.28, 0.88, vBokeh);
  float mask = 1.0 - smoothstep(1.0 - edge, 1.0, r);
  float core = exp(-r * r * mix(6.5, 2.2, vBokeh));

  // 下层点阵海：厚重深靛蓝 -> 浓郁暮光紫罗兰 -> 克制极光青（与上层冰青/暖金尖端形成清晰色温分层）
  float hNorm = clamp(vHeightNorm, 0.0, 1.0);
  float warmth = clamp((uPeakColor.r - uPeakColor.b) * 1.4, 0.0, 1.0);

  vec3 cDeepIndigo = applySaturation(max(uValleyColor * 0.48, vec3(0.012, 0.028, 0.14)), 1.35);
  vec3 cViolet = applySaturation(mix(vec3(0.08, 0.18, 0.62), vec3(0.32, 0.07, 0.64), mix(0.35, 0.9, warmth)), 1.28) * 0.78;
  vec3 cAuroraCyan = applySaturation(mix(uSlopeColor, vec3(0.02, 0.72, 0.82), 0.25), 1.15) * 0.58;

  vec3 seaRamp;
  if (hNorm < 0.45) {
    seaRamp = mix(cDeepIndigo, cViolet, smoothstep(0.04, 0.45, hNorm));
  } else {
    seaRamp = mix(cViolet, cAuroraCyan, smoothstep(0.45, 0.92, hNorm));
  }

  float driftA = sin(vWorldXZ.x * 0.015 + uPoolTime * 0.24) * cos(vWorldXZ.y * 0.019 - uPoolTime * 0.18);
  float driftB = sin((vWorldXZ.x * 0.85 - vWorldXZ.y * 0.72) * 0.012 + uColorFlowPhase * 0.62);
  float auroraField = clamp(0.5 + 0.36 * driftA + 0.26 * driftB, 0.0, 1.0);
  vec3 driftTint = mix(cViolet, cAuroraCyan, smoothstep(0.22, 0.85, auroraField));

  float waveStr = clamp((vBass * 0.5 + vMidHigh * 0.58) * uWaveColorPulse * uMusicColorReact, 0.0, 1.0);
  vec3 blended = mix(seaRamp, driftTint, 0.32 + waveStr * 0.22);
  blended = mix(uDatumColor * 0.28, blended, 0.82);
  blended = applySaturation(blended, clamp(0.95 * uRgbSaturation, 0.5, 1.8));

  // HARD HDR BLOOM ISOLATION：严格压在 Bloom 阈值一半以下
  vec3 rawCol = blended * (0.50 + 0.44 * core);
  vec3 safeCol = min(rawCol, vec3(uBloomThreshold * 0.45));

  float xFade = smoothstep(0.0, 0.16, vXNorm) * (1.0 - smoothstep(0.84, 1.0, vXNorm));
  float backFade = 1.0 - smoothstep(0.84, 1.0, vZNorm);
  float radialFade = 1.0 - smoothstep(
    0.76,
    1.06,
    length(vec2((vXNorm - 0.5) * 2.0, max(0.0, (vZNorm - 0.18) / 0.82)))
  );
  float edgeFade = xFade * backFade * mix(0.55, 1.0, radialFade);

  float fogDist = max(0.0, vViewDist - uFogStart);
  float fogTerm = fogDist * uFogDensity * 0.96;
  float fogFactor = exp(-(fogTerm * fogTerm));
  float nearFade = smoothstep(5.0, 16.0, vViewDist);

  gl_FragColor = vec4(safeCol, mask * uLowerOpacity * fogFactor * nearFade * edgeFade * mix(1.0, 0.55, vBokeh));
}
