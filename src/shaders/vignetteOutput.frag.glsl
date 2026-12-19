uniform sampler2D tDiffuse;
uniform float uVignetteStrength;

varying vec2 vUv;

vec3 acesFilmic(vec3 color) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((color * (a * color + b)) / (color * (c * color + d) + e), 0.0, 1.0);
}

vec3 linearToSRGB(vec3 color) {
  vec3 clamped = max(color, vec3(0.0));
  vec3 low = clamped * 12.92;
  vec3 high = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
  return mix(low, high, step(vec3(0.0031308), clamped));
}

void main() {
  vec3 color = texture2D(tDiffuse, vUv).rgb;

  // 克制的径向角落暗角（在线性空间施加）
  vec2 centered = vUv - 0.5;
  float radius = length(centered) * 1.25;
  float vignette = smoothstep(0.42, 1.02, radius);
  color *= 1.0 - clamp(uVignetteStrength, 0.0, 1.0) * vignette;

  // ACES Filmic 色调映射 + 线性转 sRGB
  vec3 mapped = acesFilmic(color);
  vec3 srgb = linearToSRGB(mapped);

  gl_FragColor = vec4(srgb, 1.0);
}
