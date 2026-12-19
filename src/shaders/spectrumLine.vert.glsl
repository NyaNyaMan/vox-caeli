attribute float aLocalY;
attribute float aSide;

uniform sampler2D uWaveTex;
uniform vec2 uTexSize;
uniform vec2 uStageHalf;
uniform float uHeadRow;
uniform float uPeakScale;
uniform float uLayerVerticalGap;
uniform float uDatumMode;
uniform float uLowerWaveRatio;
uniform float uLowMidRms;
uniform float uPlayEnvelope;
uniform float uTime;

varying vec2 vWorldXZ;
varying float vLocalY;
varying float vLocalX;
varying float vEnergy;
varying float vBass;
varying float vMidHigh;
varying float vRowHue;
varying float vXNorm;
varying float vViewDist;

vec4 fetchLiveWave(float xNorm) {
  float cols = uTexSize.x;
  float rows = uTexSize.y;
  float wrappedRow = mod(mod(uHeadRow + 1.0, rows) + rows, rows);
  float v = (wrappedRow + 0.5) / rows;
  float fx = clamp(xNorm, 0.0, 1.0) * (cols - 1.0);
  float c0 = floor(fx);
  float c1 = min(c0 + 1.0, cols - 1.0);
  float tx = fx - c0;
  vec4 s0 = texture2D(uWaveTex, vec2((c0 + 0.5) / cols, v));
  vec4 s1 = texture2D(uWaveTex, vec2((c1 + 0.5) / cols, v));
  return mix(s0, s1, tx);
}

void main() {
  float xNorm = (position.x + uStageHalf.x) / (2.0 * uStageHalf.x);
  vec4 wf = fetchLiveWave(xNorm);
  float waveH = wf.r * uPeakScale;

  float lowerRipple = 0.0;
  if (uDatumMode > 0.5) {
    float tremor = uLowMidRms * uPlayEnvelope * sin(position.x * 0.055 + position.z * 0.025 + uTime * 3.4) * 0.35;
    lowerRipple = wf.r * uPeakScale * uLowerWaveRatio + tremor;
  }

  float bottomY = -uLayerVerticalGap + lowerRipple;
  float span = max(0.0, waveH - bottomY) * uPlayEnvelope;
  float y = bottomY + span * aLocalY;

  vec4 mvPosition = modelViewMatrix * vec4(position.x, y, position.z, 1.0);
  float viewDist = max(-mvPosition.z, 1.0);

  // 面向相机的极细竖向激光丝：在视图空间沿世界 Y 轴垂直方向微幅展开
  vec3 viewUp = (modelViewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
  vec2 up2d = viewUp.xy;
  float upLen = length(up2d);
  vec2 perp = upLen > 0.001 ? vec2(up2d.y, -up2d.x) / upLen : vec2(1.0, 0.0);
  // 保持极细锐利光丝（核心 FWHM ~1.3px），绝不退回粗方块柱；静音归零时宽度塌缩为 0
  float visibleWidth = smoothstep(0.01, 0.08, span);
  float halfWidth = clamp(viewDist * 0.0018, 0.06, 0.42) * visibleWidth;
  mvPosition.xy += perp * (aSide * halfWidth);

  vWorldXZ = position.xz;
  vViewDist = viewDist;
  vLocalY = aLocalY;
  vLocalX = aSide;
  vEnergy = wf.r;
  vBass = clamp(wf.g, 0.0, 1.4);
  vMidHigh = clamp(wf.b, 0.0, 1.4);
  vRowHue = wf.a;
  vXNorm = xNorm;

  gl_Position = projectionMatrix * mvPosition;
}
