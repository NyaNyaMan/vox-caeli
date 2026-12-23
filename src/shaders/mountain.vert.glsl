uniform sampler2D uWaveTex;
uniform vec2 uTexSize;
uniform vec2 uStageHalf;
uniform float uHeadRow;
uniform float uRowFrac;
uniform float uPeakScale;
uniform float uHeightFloor;
uniform float uHeightCeiling;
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

  vec4 wf = sampleWaveHistory(xNorm, zNorm);
  // 取消近景过快拍平：波浪完整保留高度一路滚过镜头下方（修复 smoothstep 反向参数 UB）
  float tailFade = 1.0 - smoothstep(0.95, 1.0, zNorm);
  float waveH = wf.r * uPeakScale * tailFade;

  vec3 worldPos = vec3(position.x, waveH, position.z);
  vec4 mvPosition = modelViewMatrix * vec4(worldPos, 1.0);
  float viewDist = max(-mvPosition.z, 1.0);

  // 动态标定的前景散景（Bokeh）：屏幕底部近景必触发放大 2.5x ~ 4.4x 柔和圆光斑
  float bokeh = 1.0 - smoothstep(uBokehRange.x, uBokehRange.y, viewDist);
  float baseSize = uUpperPointSize * uPixelRatio * (145.0 / max(viewDist, 14.0));
  gl_PointSize = clamp(baseSize * mix(1.0, 4.4, bokeh * bokeh), 1.2, 42.0 * uPixelRatio);

  vWorldXZ = position.xz;
  vViewDist = viewDist;
  float relH = clamp((wf.r - uHeightFloor) / max(uHeightCeiling - uHeightFloor, 0.24), 0.0, 1.0);
  vHeightNorm = pow(relH, 1.45);
  vXNorm = xNorm;
  vZNorm = zNorm;
  vBass = clamp(wf.g, 0.0, 1.4);
  vMidHigh = clamp(wf.b, 0.0, 1.4);
  vRowHue = wf.a;
  vBokeh = bokeh;

  gl_Position = projectionMatrix * mvPosition;
}
