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

// 真实线性空间高饱和宝石原色（微提电光蓝/紫亮度，暗夜衬托下鲜明不发死）
const vec3 COL_EMERALD = vec3(0.02, 1.0, 0.42);     // #00FF96
const vec3 COL_AQUA = vec3(0.02, 0.86, 1.0);        // #00E5FF
const vec3 COL_BLUE = vec3(0.08, 0.28, 1.0);        // vivid electric blue
const vec3 COL_VIOLET = vec3(0.36, 0.14, 1.0);      // vivid electric violet
const vec3 COL_MAGENTA = vec3(1.0, 0.08, 0.36);     // #FF3B7F
const vec3 COL_AMBER = vec3(1.0, 0.36, 0.04);       // #FF8826

vec3 sampleJewelSpectrum(float t) {
  float p = fract(t);
  if (p < 0.28) return mix(COL_EMERALD, COL_AQUA, smoothstep(0.0, 0.28, p));
  if (p < 0.52) return mix(COL_AQUA, COL_VIOLET, smoothstep(0.28, 0.52, p));
  if (p < 0.78) return mix(COL_VIOLET, COL_MAGENTA, smoothstep(0.52, 0.78, p));
  return mix(COL_MAGENTA, COL_AMBER, smoothstep(0.78, 1.0, p));
}

// 4 组不同步游走的音频驱动高饱和彩色光域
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

  // 近景柔和散景圆光斑（Bokeh）vs 中远景锋利紧致星点
  float edge = mix(0.28, 0.94, vBokeh);
  float mask = 1.0 - smoothstep(1.0 - edge, 1.0, r);
  float core = exp(-r * r * mix(6.0, 1.6, vBokeh));

  // 1) 全宽三色域宝石光谱底色（左翡翠绿 → 中深海蓝/电光紫 → 右洋红/琥珀）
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

  // 2) 游走彩色光域
  vec3 poolCol;
  float poolStr;
  evaluateColorPools(vWorldXZ, poolCol, poolStr);
  poolStr *= clamp(uPoolIntensity, 0.0, 2.2);

  // 3) 逐排滚动 RGB 色浪
  vec3 rowHueCol = sampleJewelSpectrum(vRowHue + uColorFlowPhase * 0.02);
  vec3 beatBandCol = mix(
    mix(COL_MAGENTA, COL_AMBER, clamp(vBass * 0.65, 0.0, 0.8)),
    mix(COL_EMERALD, COL_AQUA, 0.35),
    clamp(vMidHigh / max(vBass + vMidHigh, 0.001), 0.0, 1.0)
  );
  vec3 waveBandCol = mix(rowHueCol, beatBandCol, 0.58);
  float waveBandStr =
    clamp((vBass * 0.75 + vMidHigh * 0.92) * clamp(uBeatFlashGain, 0.0, 2.5) * 0.62, 0.0, 1.4) *
    clamp(uWaveColorPulse, 0.0, 2.2) *
    clamp(uMusicColorReact, 0.0, 2.0);

  // 直接给粒子本体赋高饱和宝石色（彻底拒绝惨白工程点！）
  vec3 gemCol = mix(zoneBase, poolCol, clamp(poolStr * 0.48, 0.0, 0.72));
  gemCol = mix(gemCol, waveBandCol, clamp(waveBandStr * 0.65, 0.0, 0.82));
  gemCol = applySaturation(gemCol, max(0.8, uRgbSaturation));

  float crest = smoothstep(0.08, 0.78, vHeightNorm);
  float valleyFloor = mix(0.32, 0.14, clamp(uValleyDimming, 0.0, 1.0));
  vec3 valleyGem = gemCol * valleyFloor;
  vec3 bodyCol = mix(valleyGem, gemCol, clamp(crest * 0.90 + poolStr * 0.38 + waveBandStr * 0.72, 0.0, 1.0));

  // 中心高亮提纯严格限制 ≤ 18%，保持宝石彩色本色绝不洗白
  vec3 orbColor = mix(bodyCol, bodyCol * 1.20 + vec3(0.03), core * 0.18 * (1.0 - vBokeh * 0.85));

  // 针对 AdditiveBlending 标定的有色 HDR 亮度甜点区，让彩色宝石在极暗夜空中熠熠生辉
  float intensity = mix(
    0.46,
    1.24,
    clamp(crest * 0.66 + poolStr * 0.28 + waveBandStr * 0.56, 0.0, 1.0)
  );
  float bloomKiss =
    smoothstep(0.44, 0.96, crest + waveBandStr * 0.45) * max(0.0, uBloomThreshold * 1.55 - 1.08);
  vec3 hdrCol = orbColor * (intensity + bloomKiss);

  // 保留近景波浪直至贴近镜头下方，仅在最远翼做柔和消融（修复反向 smoothstep 与 pow(0,2) UB）
  float xFade = smoothstep(0.0, 0.16, vXNorm) * (1.0 - smoothstep(0.84, 1.0, vXNorm));
  float backFade = 1.0 - smoothstep(0.84, 1.0, vZNorm);
  float radialFade = 1.0 - smoothstep(
    0.76,
    1.06,
    length(vec2((vXNorm - 0.5) * 2.0, max(0.0, (vZNorm - 0.18) / 0.82)))
  );
  float edgeFade = xFade * backFade * mix(0.55, 1.0, radialFade);

  float fogDist = max(0.0, vViewDist - uFogStart);
  float fogTerm = fogDist * uFogDensity;
  float fogFactor = exp(-(fogTerm * fogTerm));
  // 前景散景光斑柔和透明衰减，避免叠加过曝成一片白
  float bokehAlpha = mix(0.92, 0.26, vBokeh * 0.88);
  float alpha = mask * fogFactor * bokehAlpha * edgeFade;

  gl_FragColor = vec4(hdrCol, alpha);
}
