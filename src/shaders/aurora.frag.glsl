uniform sampler2D uWaveTex;
uniform vec2 uTexSize;
uniform float uHeadRow;
uniform float uTime;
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

  // 垂直极光褶皱条纹（随时间缓慢流动）
  float bandA = 0.5 + 0.5 * sin(vUv.x * 26.0 + uTime * 0.35 + sin(vUv.x * 9.0 - uTime * 0.22) * 1.4);
  float bandB = 0.5 + 0.5 * cos(vUv.x * 17.0 - uTime * 0.28);
  float curtains = mix(0.45, 1.0, bandA * 0.65 + bandB * 0.35);

  // 极光高度随实时音频能量抬升
  float reach = 0.36 + 0.62 * clamp(liveEnergy * 0.95, 0.0, 1.0);
  float vertFade = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(reach * 0.35, reach, vUv.y));
  float sideFade = smoothstep(0.0, 0.12, vUv.x) * (1.0 - smoothstep(0.88, 1.0, vUv.x));

  float colorMix = clamp(vUv.y * 0.85 + liveEnergy * 0.55, 0.0, 1.2);
  vec3 col = colorMix < 0.55
    ? mix(uValleyColor, uSlopeColor, smoothstep(0.05, 0.55, colorMix))
    : mix(uSlopeColor, uPeakColor, smoothstep(0.55, 1.15, colorMix));

  // 克制亮度（主要在 Bloom 阈值以下，避免抢夺前景点阵焦点）
  vec3 safeCol = min(col * (0.65 + 0.45 * liveEnergy), vec3(uBloomThreshold * 0.82));

  float f = vViewDist * uFogDensity * 0.68;
  float fogFactor = exp(-(f * f));
  float alpha = vertFade * sideFade * curtains * (0.14 + 0.22 * liveEnergy) * uIntensity * fogFactor;

  gl_FragColor = vec4(safeCol, clamp(alpha, 0.0, 0.42));
}
