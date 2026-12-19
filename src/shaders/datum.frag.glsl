uniform vec3 uDatumColor;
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
varying float vXNorm;
varying float vZNorm;
varying float vBass;
varying float vMidHigh;
varying float vRowHue;
varying float vBokeh;

const vec3 COL_EMERALD = vec3(0.02, 1.0, 0.42);
const vec3 COL_AQUA = vec3(0.02, 0.86, 1.0);
const vec3 COL_BLUE = vec3(0.08, 0.28, 1.0);
const vec3 COL_VIOLET = vec3(0.36, 0.14, 1.0);
const vec3 COL_MAGENTA = vec3(1.0, 0.08, 0.36);
const vec3 COL_AMBER = vec3(1.0, 0.36, 0.04);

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
  vec2 pc = gl_PointCoord - 0.5;
  float r = length(pc) * 2.0;
  if (r > 1.0) discard;

  float edge = mix(0.28, 0.88, vBokeh);
  float mask = 1.0 - smoothstep(1.0 - edge, 1.0, r);
  float core = exp(-r * r * mix(6.5, 2.2, vBokeh));

  // 下层同步承接约 40% 饱和度的宝石光谱与游走光域
  vec3 poolCol;
  float poolStr;
  evaluateColorPools(vWorldXZ, poolCol, poolStr);
  vec3 rowCol = sampleJewelSpectrum(vRowHue + uColorFlowPhase * 0.02);
  float waveStr = clamp((vBass * 0.65 + vMidHigh * 0.75) * uWaveColorPulse * uMusicColorReact, 0.0, 1.2);

  vec3 deepBase = mix(uDatumColor * 0.36, vec3(0.012, 0.032, 0.088), clamp(uValleyDimming, 0.0, 1.0) * 0.6);
  vec3 echoRgb = mix(poolCol, rowCol, clamp(waveStr * 0.55, 0.0, 0.75));
  echoRgb = applySaturation(echoRgb, 0.58 * clamp(uRgbSaturation, 0.2, 2.0));

  float echoAmt = clamp((poolStr * uPoolIntensity * 0.4 + waveStr * 0.44) * 0.9, 0.0, 0.85);
  vec3 blended = mix(deepBase, echoRgb, echoAmt);

  // HARD HDR BLOOM ISOLATION：严格压在 Bloom 阈值一半以下
  vec3 rawCol = blended * (0.56 + 0.44 * core);
  vec3 safeCol = min(rawCol, vec3(uBloomThreshold * 0.48));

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
