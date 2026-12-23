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

vec3 applySaturation(vec3 color, float sat) {
  float lum = dot(color, vec3(0.2126, 0.7152, 0.0722));
  return max(vec3(0.0), mix(vec3(lum), color, sat));
}

void main() {
  // 横向极细高斯截面（锐利霓虹细丝 + 丝滑抗锯齿边缘）
  float crossGlow = exp(-(vLocalX * vLocalX) * 5.2);

  // 上层波峰纤线色温分层：电光冰青主杆 -> 暖琥珀金/微亮冷白尖端（与下层深靛蓝/紫罗兰海面拉开冷暖层次）
  float y1 = clamp(vLocalY, 0.0, 1.0);
  float warmth = clamp((uPeakColor.r - uPeakColor.b) * 1.4, 0.0, 1.0);

  vec3 cRoot = applySaturation(mix(uValleyColor * 1.15, vec3(0.22, 0.14, 0.76), mix(0.28, 0.65, warmth)), 1.24);
  vec3 cShaft = applySaturation(mix(uSlopeColor, vec3(0.04, 0.88, 0.96), 0.28), 1.25);
  vec3 cTip = applySaturation(mix(uPeakColor, vec3(1.0, 0.64, 0.20), 0.24 * warmth), 1.20);

  float drift = 0.5 + 0.5 * sin(vXNorm * 5.2 + uPoolTime * 0.28 + uColorFlowPhase * 0.55);
  vec3 shaftCol = mix(cRoot, cShaft, smoothstep(0.0, 0.52, y1 + (drift - 0.5) * 0.18));
  float tipZone = smoothstep(0.54, 0.98, y1);
  vec3 baseCol = mix(shaftCol, cTip, tipZone * (0.68 + 0.32 * clamp(vEnergy, 0.0, 1.0)));

  float waveStr = clamp((vBass * 0.45 + vMidHigh * 0.65) * uWaveColorPulse * uMusicColorReact, 0.0, 1.1);
  baseCol = applySaturation(baseCol, clamp(uRgbSaturation * 1.04, 0.85, 1.85));

  // 反转纵向渐变：底部向基准面柔和渐隐（alpha ~0.15），越靠近波峰顶端越锐利明亮
  float baseFade = smoothstep(0.0, 0.08, y1);
  float vertAlpha = mix(0.15, 1.0, y1 * sqrt(y1)) * mix(0.6, 1.0, baseFade);
  float tipSpark = smoothstep(0.76, 1.0, y1);

  // 顶端 HDR 自发光柔和提亮，保留鲜明冰青/暖金尖端色彩而不惨白
  vec3 crestCol = mix(baseCol, baseCol * 1.18 + vec3(0.04), tipSpark * 0.24);
  float hdrGain = mix(0.50, 1.22, y1) * uLineGlow;
  vec3 hdrCol = crestCol * hdrGain;
  hdrCol = hdrCol / (vec3(1.0) + hdrCol * 0.28);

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
    clamp(0.88 + waveStr * 0.14, 0.0, 1.08);

  gl_FragColor = vec4(hdrCol, clamp(alpha, 0.0, 0.95));
}
