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

// 4 阶高饱和明度分层极光色谱（实时联动全部 PRESETS 与 OPTIONS -> COLOR）
// 0.00~0.28 深海午夜靛蓝/暗钴蓝（低亮高饱，副歌绝不洗白）
// 0.28~0.58 浓郁暮光紫罗兰/电光深品红（中亮高饱，鲜明层次）
// 0.58~0.88 纯粹极光冰青/翡翠青蓝（控制单通道不过曝，绝不泛白）
// 0.88~1.00 仅最顶端 10% 浪尖：暖琥珀金 -> 锐利冷白星光
vec3 sampleTieredThemeRamp(float h, float spectralShift) {
  vec3 cValley = applySaturation(max(uValleyColor * 0.58, vec3(0.015, 0.04, 0.16)), 1.38);

  // Detect cool-monochrome vs warm-contrast themes from peak warmth (r - b)
  float warmth = clamp((uPeakColor.r - uPeakColor.b) * 1.4, 0.0, 1.0);
  vec3 violetWaist = mix(vec3(0.32, 0.08, 0.72), vec3(0.56, 0.06, 0.52), 0.35);
  vec3 royalWaist = vec3(0.08, 0.22, 0.78);
  vec3 cWaist = applySaturation(mix(royalWaist, violetWaist, mix(0.32, 0.92, warmth)), 1.32);

  // Keep aurora shoulder strictly saturated cyan-teal (NO premature white blend)
  vec3 cShoulder = applySaturation(mix(uSlopeColor, vec3(0.02, 0.78, 0.86), 0.22), 1.24) * 0.84;

  // Peak amber-gold crown (only top 10%+) -> razor-sharp starlight tip
  vec3 cCrown = applySaturation(mix(uPeakColor, vec3(1.0, 0.54, 0.12), 0.22 * warmth), 1.18);
  vec3 cTipWhite = mix(cCrown, vec3(0.96, 0.98, 1.0), 0.58);

  float hs = clamp(h + spectralShift, 0.0, 1.0);
  if (hs < 0.28) {
    return mix(cValley, cWaist, smoothstep(0.02, 0.28, hs));
  }
  if (hs < 0.58) {
    return mix(cWaist, cShoulder, smoothstep(0.28, 0.58, hs));
  }
  if (hs < 0.88) {
    return mix(cShoulder, cCrown, smoothstep(0.58, 0.88, hs));
  }
  return mix(cCrown, cTipWhite, smoothstep(0.88, 1.0, hs));
}

// 主题关联的慢速游走光域（保持浓郁深邃色相，绝不洗成一片灰白）
void evaluateColorPools(vec2 xz, out vec3 outColor, out float outStrength) {
  float t = uPoolTime;
  float flash = clamp(uBeatFlashGain, 0.0, 2.5);

  vec3 poolCyan = applySaturation(mix(uSlopeColor, vec3(0.0, 0.82, 0.88), 0.28), 1.25) * 0.78;
  vec3 poolViolet = applySaturation(mix(uValleyColor * 1.35, vec3(0.36, 0.09, 0.82), 0.65), 1.32) * 0.82;
  vec3 poolAmber = applySaturation(mix(uPeakColor, vec3(0.98, 0.28, 0.42), 0.28), 1.22) * 0.88;

  vec2 c1 = vec2(-92.0 + sin(t * 0.18) * 86.0, -70.0 + cos(t * 0.14) * 70.0);
  float r1 = 82.0 + uMidEnergy * 48.0;
  float w1 = exp(-dot(xz - c1, xz - c1) / (r1 * r1)) * (0.45 + uMidEnergy * 0.82);

  vec2 c2 = vec2(88.0 + cos(t * 0.16) * 82.0, -90.0 + sin(t * 0.20) * 64.0);
  float r2 = 76.0 + uBassPulse * 52.0 * min(flash, 1.4);
  float w2 = exp(-dot(xz - c2, xz - c2) / (r2 * r2)) * (0.40 + uBassPulse * 0.90 * flash);

  vec2 c3 = vec2(sin(t * 0.12 + 2.1) * 112.0, -48.0 + cos(t * 0.17 + 1.2) * 78.0);
  float r3 = 96.0 + (uMidEnergy + uHighSpark) * 26.0;
  float w3 = exp(-dot(xz - c3, xz - c3) / (r3 * r3)) * (0.42 + uHighSpark * 0.42);

  float wSum = w1 + w2 + w3 + 0.0001;
  outColor = (poolCyan * w1 + poolAmber * w2 + poolViolet * w3) / wSum;
  outStrength = clamp(w1 + w2 + w3, 0.0, 1.25);
}

void main() {
  vec2 pc = gl_PointCoord - 0.5;
  float r = length(pc) * 2.0;
  if (r > 1.0) discard;

  // 近景柔和散景圆光斑（Bokeh）vs 中远景锋利紧致星点
  float edge = mix(0.28, 0.94, vBokeh);
  float mask = 1.0 - smoothstep(1.0 - edge, 1.0, r);
  float core = exp(-r * r * mix(6.0, 1.6, vBokeh));

  // 1) 波谷锚定 + pow(1.45) 拉伸后的 4 阶色带 + 显著的频谱轴色温偏移
  // 低频偏沉稳蓝紫、中频紫青交织、高频极光青带微金尖峰
  float hNorm = clamp(vHeightNorm, 0.0, 1.0);
  float spectralTemp = (vXNorm - 0.5) * 0.30 + (vMidHigh - vBass) * 0.16;
  vec3 rampCol = sampleTieredThemeRamp(hNorm, spectralTemp);

  // 2) 缓慢流动且肉眼清晰的 2D 空间极光色流（Spatial Aurora Drift）
  float driftA = sin(vWorldXZ.x * 0.015 + uPoolTime * 0.24) * cos(vWorldXZ.y * 0.019 - uPoolTime * 0.18);
  float driftB = sin((vWorldXZ.x * 0.85 - vWorldXZ.y * 0.72) * 0.012 + uColorFlowPhase * 0.62);
  float auroraWave = clamp(0.5 + 0.36 * driftA + 0.26 * driftB, 0.0, 1.0);
  float warmth = clamp((uPeakColor.r - uPeakColor.b) * 1.4, 0.0, 1.0);
  vec3 driftLow = applySaturation(mix(uValleyColor * 0.92, vec3(0.32, 0.08, 0.76), mix(0.28, 0.72, warmth)), 1.32);
  vec3 driftMid = applySaturation(mix(uSlopeColor * 0.82, vec3(0.02, 0.76, 0.88), 0.26), 1.24);
  vec3 driftCol = mix(driftLow, driftMid, smoothstep(0.18, 0.84, auroraWave));

  // 3) 游走光域与逐排滚动脉冲色带
  vec3 poolCol;
  float poolStr;
  evaluateColorPools(vWorldXZ, poolCol, poolStr);
  poolStr *= clamp(uPoolIntensity, 0.0, 2.2);

  vec3 pulseTint = mix(
    applySaturation(mix(uPeakColor, vec3(0.92, 0.20, 0.52), 0.28), 1.22),
    applySaturation(mix(uSlopeColor, vec3(0.06, 0.86, 0.96), 0.25), 1.22),
    clamp(vMidHigh / max(vBass + vMidHigh, 0.001), 0.0, 1.0)
  );
  float waveBandStr =
    clamp((vBass * 0.55 + vMidHigh * 0.72) * clamp(uBeatFlashGain, 0.0, 2.5) * 0.48, 0.0, 1.1) *
    clamp(uWaveColorPulse, 0.0, 2.2) *
    clamp(uMusicColorReact, 0.0, 2.0);

  // 多层融合：以 4 阶色带为绝对骨架，保留鲜明波谷/波腰/波肩/峰顶反差
  vec3 gemCol = mix(rampCol, driftCol, 0.26 * (1.0 - smoothstep(0.75, 1.0, hNorm)));
  gemCol = mix(gemCol, poolCol, clamp(poolStr * 0.26, 0.0, 0.46));
  gemCol = mix(gemCol, pulseTint, clamp(waveBandStr * 0.34, 0.0, 0.48));
  gemCol = applySaturation(gemCol, clamp(uRgbSaturation * 1.08, 0.85, 1.95));

  // 严格明度分层：波谷压深保底、波腰显色不泛灰、仅浪尖绽放高光
  float valleyFloor = mix(0.32, 0.14, clamp(uValleyDimming, 0.0, 1.0));
  float lumLift = smoothstep(0.05, 0.92, hNorm);
  vec3 bodyCol = mix(gemCol * valleyFloor, gemCol, clamp(lumLift * 0.94 + waveBandStr * 0.26, 0.0, 1.0));

  // 仅最顶部 12% 浪尖允许微量星尘冷白 core 提纯
  float peakMask = smoothstep(0.84, 1.0, hNorm);
  vec3 orbColor = mix(bodyCol, bodyCol * 1.18 + vec3(0.04), core * 0.22 * peakMask * (1.0 - vBokeh * 0.85));

  // 远景密集重叠区密度亮度补偿（防 AdditiveBlending 远山叠成一片惨白青！）
  float densityComp = mix(1.0, 0.54, smoothstep(52.0, 190.0, vViewDist));
  float baseIntensity = mix(0.28, 0.98, clamp(pow(hNorm, 0.9) * 0.82 + waveBandStr * 0.24, 0.0, 1.0));
  float bloomKiss =
    smoothstep(0.82, 1.0, hNorm + waveBandStr * 0.12) * max(0.0, uBloomThreshold * 1.45 - 0.88);
  vec3 hdrCol = orbColor * (baseIntensity + bloomKiss) * densityComp;

  // 色度保护软压顶（Color Soft-Knee）：杜绝单点通道过曝导致中段去饱和发白
  hdrCol = hdrCol / (vec3(1.0) + hdrCol * 0.34);

  // 保留近景波浪直至贴近镜头下方，仅在最远翼做柔和消融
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
  float bokehAlpha = mix(0.92, 0.26, vBokeh * 0.88);
  float alpha = mask * fogFactor * bokehAlpha * edgeFade;

  gl_FragColor = vec4(hdrCol, alpha);
}
