uniform vec3 uValleyColor;
uniform vec3 uSlopeColor;
uniform vec3 uPeakColor;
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
uniform float uLineOpacity;
uniform float uLineGlow;
uniform float uPlayEnvelope;
uniform float uFogStart;
uniform float uFogDensity;
uniform float uBloomThreshold;

varying vec2 vWorldXZ;
varying float vLocalY;
varying float vLocalX;
varying float vEnergy;
varying float vBass;
varying float vMidHigh;
varying float vRowHue;
varying float vXNorm;
varying float vViewDist;

// 与 mountain.frag.glsl 同步的高饱和宝石线性原色
const vec3 COL_EMERALD = vec3(0.02, 1.0, 0.42);     // #00FF96
const vec3 COL_AQUA = vec3(0.02, 0.86, 1.0);        // #00E5FF
const vec3 COL_BLUE = vec3(0.08, 0.28, 1.0);        // vivid electric blue
const vec3 COL_VIOLET = vec3(0.36, 0.14, 1.0);      // vivid electric violet
const vec3 COL_MAGENTA = vec3(1.0, 0.08, 0.36);     // #FF3B7F
const vec3 COL_AMBER = vec3(1.0, 0.36, 0.04);       // #FF8826

vec3 applySaturation(vec3 color, float sat) {
  float lum = dot(color, vec3(0.2126, 0.7152, 0.0722));
  return max(vec3(0.0), mix(vec3(lum), color, sat));
}

vec3 sampleJewelSpectrum(float t) {
  float p = fract(t);
  if (p < 0.28) return mix(COL_EMERALD, COL_AQUA, smoothstep(0.0, 0.28, p));
  if (p < 0.52) return mix(COL_AQUA, COL_VIOLET, smoothstep(0.28, 0.52, p));
  if (p < 0.78) return mix(COL_VIOLET, COL_MAGENTA, smoothstep(0.52, 0.78, p));
  return mix(COL_MAGENTA, COL_AMBER, smoothstep(0.78, 1.0, p));
}

void evaluateColorPools(vec2 xz, out vec3 outColor, out float outStrength) {
  float t = uPoolTime;
  float flash = clamp(uBeatFlashGain, 0.0, 2.5);

  vec2 c1 = vec2(-85.0 + sin(t * 0.23) * 76.0, -70.0 + cos(t * 0.17) * 72.0);
  float r1 = 76.0 + uMidEnergy * 58.0;
  float w1 = exp(-dot(xz - c1, xz - c1) / (r1 * r1)) * (0.52 + uMidEnergy * 1.15);
  vec3 col1 = mix(COL_EMERALD, COL_AQUA, 0.28);

  vec2 c2 = vec2(82.0 + cos(t * 0.19) * 84.0, -88.0 + sin(t * 0.25) * 66.0);
  float r2 = 72.0 + uBassPulse * 68.0 * min(flash, 1.6);
  float w2 = exp(-dot(xz - c2, xz - c2) / (r2 * r2)) * (0.48 + uBassPulse * 1.35 * flash);
  vec3 col2 = mix(COL_MAGENTA, COL_AMBER, clamp(uBassPulse * 0.65, 0.0, 0.8));

  vec2 c3 = vec2(sin(t * 0.14 + 2.1) * 105.0, -45.0 + cos(t * 0.21 + 1.2) * 82.0);
  float r3 = 88.0 + (uMidEnergy + uBassPulse) * 32.0;
  float w3 = exp(-dot(xz - c3, xz - c3) / (r3 * r3)) * (0.38 + (uMidEnergy * 0.4 + uHighSpark * 0.5));
  vec3 col3 = mix(COL_VIOLET, COL_BLUE, 0.45);

  vec2 c4 = vec2(-22.0 + cos(t * 0.16 + 4.0) * 112.0, -125.0 + sin(t * 0.18 + 3.1) * 58.0);
  float r4 = 68.0 + (uBassPulse * 0.65 + uHighSpark * 0.55) * 52.0;
  float w4 = exp(-dot(xz - c4, xz - c4) / (r4 * r4)) * (0.42 + (uBassPulse * 0.65 + uHighSpark * 0.65) * flash);
  vec3 col4 = mix(COL_AMBER, COL_MAGENTA, 0.35);

  float wSum = w1 + w2 + w3 + w4 + 0.0001;
  outColor = (col1 * w1 + col2 * w2 + col3 * w3 + col4 * w4) / wSum;
  outStrength = clamp(w1 + w2 + w3 + w4, 0.0, 1.6);
}

void main() {
  // 横向极细高斯截面（锐利霓虹细丝 + 丝滑抗锯齿边缘）
  float crossGlow = exp(-(vLocalX * vLocalX) * 5.2);

  // 1) 与上层波源点阵同步的全宽三色域底色
  float wideSpan = clamp(vXNorm * 0.92 + sin(uColorFlowPhase * 0.45) * 0.08, 0.0, 1.0);
  vec3 zoneBase;
  if (wideSpan < 0.46) {
    zoneBase = mix(COL_EMERALD, mix(COL_BLUE, COL_VIOLET, 0.52), smoothstep(0.08, 0.46, wideSpan));
  } else {
    zoneBase = mix(
      mix(COL_BLUE, COL_VIOLET, 0.52),
      mix(COL_MAGENTA, COL_AMBER, smoothstep(0.68, 0.96, wideSpan)),
      smoothstep(0.46, 0.78, wideSpan)
    );
  }

  // 2) 游走彩色光域 + 逐排滚动 RGB 色浪
  vec3 poolCol;
  float poolStr;
  evaluateColorPools(vWorldXZ, poolCol, poolStr);
  poolStr *= clamp(uPoolIntensity, 0.0, 2.2);

  vec3 rowCol = sampleJewelSpectrum(vRowHue + uColorFlowPhase * 0.02);
  float waveStr = clamp((vBass * 0.68 + vMidHigh * 0.85) * uWaveColorPulse * uMusicColorReact, 0.0, 1.3);

  vec3 baseCol = mix(zoneBase, poolCol, clamp(poolStr * 0.45, 0.0, 0.68));
  baseCol = mix(baseCol, rowCol, clamp(0.28 + waveStr * 0.52, 0.0, 0.88));
  baseCol = applySaturation(baseCol, max(0.9, uRgbSaturation));

  // 反转纵向渐变：底部向基准面柔和渐隐（alpha ~0.15），越靠近波峰顶端越锐利明亮
  float y1 = clamp(vLocalY, 0.0, 1.0);
  float baseFade = smoothstep(0.0, 0.08, y1);
  float vertAlpha = mix(0.15, 1.0, y1 * sqrt(y1)) * mix(0.6, 1.0, baseFade);
  float tipSpark = smoothstep(0.62, 1.0, y1);

  // 顶端 HDR 自发光推至 ~1.3 ~ 1.8，吃到克制的彩色 Bloom 辉光而不惨白
  vec3 crestCol = mix(baseCol, baseCol * 1.18 + vec3(0.05), tipSpark * 0.25);
  float hdrGain = mix(0.55, 1.28, y1) * uLineGlow;
  vec3 hdrCol = crestCol * hdrGain;

  float xFade = smoothstep(0.0, 0.16, vXNorm) * (1.0 - smoothstep(0.84, 1.0, vXNorm));
  // 减弱远景雾效吞噬：衰减系数乘以 0.40，保持中远景前沿激光线清晰可见
  float fogDist = max(0.0, vViewDist - uFogStart);
  float f = fogDist * uFogDensity * 0.40;
  float fogFactor = exp(-(f * f));

  // 严格保留静音归零原则
  float activeMask = smoothstep(0.025, 0.14, vEnergy) * uPlayEnvelope;
  float alpha =
    crossGlow *
    vertAlpha *
    clamp(uLineOpacity, 0.0, 1.0) *
    activeMask *
    xFade *
    fogFactor *
    clamp(0.85 + poolStr * uPoolIntensity * 0.2, 0.0, 1.12);

  gl_FragColor = vec4(hdrCol, clamp(alpha, 0.0, 0.95));
}
