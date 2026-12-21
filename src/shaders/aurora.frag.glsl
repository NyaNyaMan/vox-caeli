uniform sampler2D uWaveTex;
uniform vec2 uTexSize;
uniform float uHeadRow;
uniform float uTime;
uniform float uChoirSwell;
uniform float uIntensity;
uniform float uFogDensity;
uniform float uBloomThreshold;
uniform vec3 uValleyColor;
uniform vec3 uSlopeColor;
uniform vec3 uPeakColor;

varying vec2 vUv;
varying float vViewDist;

vec4 sampleLiveRow(float xNorm) {
  float cols = uTexSize.x;
  float rows = uTexSize.y;
  float liveRow = mod(mod(uHeadRow + 1.0, rows) + rows, rows);
  float v = (liveRow + 0.5) / rows;
  float fx = clamp(xNorm, 0.0, 1.0) * (cols - 1.0);
  float c0 = floor(fx);
  float c1 = min(c0 + 1.0, cols - 1.0);
  float tx = fx - c0;
  vec4 s0 = texture2D(uWaveTex, vec2((c0 + 0.5) / cols, v));
  vec4 s1 = texture2D(uWaveTex, vec2((c1 + 0.5) / cols, v));
  return mix(s0, s1, tx);
}

void main() {
  float liveEnergy = clamp(sampleLiveRow(vUv.x).r, 0.0, 1.4);
  float swell = clamp(uChoirSwell, 0.0, 1.6);

  // 垂直极光褶皱条纹（随时间缓慢流动）+ 合唱/弦乐拉升时的细腻光丝层次
  float bandA = 0.5 + 0.5 * sin(vUv.x * 26.0 + uTime * 0.35 + sin(vUv.x * 9.0 - uTime * 0.22) * 1.4);
  float bandB = 0.5 + 0.5 * cos(vUv.x * 17.0 - uTime * 0.28);
  float finePillars = pow(0.5 + 0.5 * sin(vUv.x * 56.0 - uTime * 0.48 + bandA * 2.2), 2.3);
  float curtains = mix(0.45, 1.0, bandA * 0.65 + bandB * 0.35);
  curtains *= mix(1.0, 0.72 + finePillars * 0.78, clamp(swell * 0.55, 0.0, 0.8));

  // 极光高度随实时音频能量与合唱包络平滑抬升
  float reach = clamp(0.36 + 0.62 * clamp(liveEnergy * 0.95, 0.0, 1.0) + swell * 0.24, 0.36, 0.98);
  float vertFade = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(reach * 0.35, reach, vUv.y));
  float sideFade = smoothstep(0.0, 0.12, vUv.x) * (1.0 - smoothstep(0.88, 1.0, vUv.x));

  float colorMix = clamp(vUv.y * 0.85 + liveEnergy * 0.55, 0.0, 1.2);
  vec3 col = colorMix < 0.55
    ? mix(uValleyColor, uSlopeColor, smoothstep(0.05, 0.55, colorMix))
    : mix(uSlopeColor, uPeakColor, smoothstep(0.55, 1.15, colorMix));

  // 克制亮度（静息在 Bloom 阈值以下，高音合唱推高时柔和泛出光晕）
  vec3 safeCol = min(
    col * (0.65 + 0.45 * liveEnergy + swell * 0.34),
    vec3(uBloomThreshold * (0.82 + swell * 0.24))
  );

  float f = vViewDist * uFogDensity * 0.68;
  float fogFactor = exp(-(f * f));
  float alpha =
    vertFade * sideFade * curtains * (0.14 + 0.22 * liveEnergy) * (1.0 + swell * 0.48) * uIntensity * fogFactor;

  gl_FragColor = vec4(safeCol, clamp(alpha, 0.0, 0.56));
}
