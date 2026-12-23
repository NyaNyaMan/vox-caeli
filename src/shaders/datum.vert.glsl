uniform sampler2D uWaveTex;
uniform vec2 uTexSize;
uniform vec2 uStageHalf;
uniform float uHeadRow;
uniform float uRowFrac;
uniform float uPeakScale;
uniform float uHeightFloor;
uniform float uHeightCeiling;
uniform float uLayerVerticalGap;
uniform float uDatumMode;
uniform float uLowerWaveRatio;
uniform float uLowMidRms;
uniform float uTime;
uniform float uUpperPointSize;
uniform float uPixelRatio;
uniform vec2 uBokehRange;

varying vec2 vWorldXZ;
varying float vViewDist;
varying float vHeightNorm;
varying float vXNorm;
varying float vZNorm;
varying float vBass;
varying float vMidHigh;
varying float vRowHue;
varying float vBokeh;

vec4 fetchWaveRow(float xNorm, float rowIdx) {
  float cols = uTexSize.x;
  float rows = uTexSize.y;
  float wrappedRow = mod(mod(rowIdx, rows) + rows, rows);
  float v = (wrappedRow + 0.5) / rows;
  float fx = clamp(xNorm, 0.0, 1.0) * (cols - 1.0);
  float c0 = floor(fx);
  float c1 = min(c0 + 1.0, cols - 1.0);
  float tx = fx - c0;
  vec4 s0 = texture2D(uWaveTex, vec2((c0 + 0.5) / cols, v));
  vec4 s1 = texture2D(uWaveTex, vec2((c1 + 0.5) / cols, v));
  return mix(s0, s1, tx);
}

vec4 sampleWaveHistory(float xNorm, float zNorm) {
  float maxAge = uTexSize.y - 3.0;
  float d = clamp(zNorm, 0.0, 1.0) * maxAge;
  if (d < uRowFrac) {
    float t = d / max(uRowFrac, 0.0001);
    return mix(fetchWaveRow(xNorm, uHeadRow + 1.0), fetchWaveRow(xNorm, uHeadRow), t);
  }
  float shifted = d - uRowFrac;
  float k0 = floor(shifted);
  float f = shifted - k0;
  vec4 r0 = fetchWaveRow(xNorm, uHeadRow - k0);
  vec4 r1 = fetchWaveRow(xNorm, uHeadRow - k0 - 1.0);
  return mix(r0, r1, f);
}

void main() {
  float xNorm = (position.x + uStageHalf.x) / (2.0 * uStageHalf.x);
  float zNorm = (position.z + uStageHalf.y) / (2.0 * uStageHalf.y);
  float tailFade = 1.0 - smoothstep(0.95, 1.0, zNorm);

  vec4 wf = sampleWaveHistory(xNorm, zNorm);

  float ripple = 0.0;
  if (uDatumMode > 0.5) {
    float tremor = uLowMidRms * sin(position.x * 0.055 + position.z * 0.025 + uTime * 3.4) * 0.45;
    ripple = (wf.r * uPeakScale * uLowerWaveRatio + tremor) * tailFade;
  }

  vec3 worldPos = vec3(position.x, -uLayerVerticalGap + ripple, position.z);
  vec4 mvPosition = modelViewMatrix * vec4(worldPos, 1.0);
  float viewDist = max(-mvPosition.z, 1.0);

  // 轻度前景散景柔化，与上层动态散景区间保持光学一致
  float bokeh = 1.0 - smoothstep(uBokehRange.x, uBokehRange.y, viewDist);
  float baseSize = uUpperPointSize * 0.78 * uPixelRatio * (145.0 / max(viewDist, 14.0));
  gl_PointSize = clamp(baseSize * mix(1.0, 2.4, bokeh * bokeh), 1.0, 20.0 * uPixelRatio);

  vWorldXZ = position.xz;
  vViewDist = viewDist;
  float relH = clamp((wf.r - uHeightFloor) / max(uHeightCeiling - uHeightFloor, 0.24), 0.0, 1.0);
  vHeightNorm = pow(relH, 1.35);
  vXNorm = xNorm;
  vZNorm = zNorm;
  vBass = clamp(wf.g, 0.0, 1.4);
  vMidHigh = clamp(wf.b, 0.0, 1.4);
  vRowHue = wf.a;
  vBokeh = bokeh;

  gl_Position = projectionMatrix * mvPosition;
}
