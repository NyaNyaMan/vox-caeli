uniform vec3 uSkyHorizon;
uniform vec3 uSkyZenith;

varying vec3 vWorldDirection;

void main() {
  vec3 dir = normalize(vWorldDirection);

  // 真实极深午夜黑蓝线性基底（sRGB #02050D ~ #050A18 对应线性 ~0.001 ~ 0.008）
  vec3 col;
  if (dir.y >= 0.0) {
    float blend = sqrt(clamp(dir.y, 0.0, 1.0));
    col = mix(uSkyHorizon, uSkyZenith, blend);
  } else {
    float downBlend = smoothstep(0.0, 0.35, -dir.y);
    col = mix(uSkyHorizon, uSkyZenith * 0.65, downBlend);
  }

  // 地平线极克制的冷蓝微光边际
  float horizonBand = exp(-abs(dir.y - 0.03) * 11.0);
  float ax = abs(dir.x);
  col += vec3(0.0018, 0.0052, 0.013) * (ax * ax) * horizonBand;

  // 左上角严格局部且极克制的暮蓝暗光（线性 <= 0.017，sRGB <= 0.14）
  vec3 upperLeftDir = normalize(vec3(-0.66, 0.44, -0.60));
  float dUl = max(0.0, dot(dir, upperLeftDir));
  float dUl2 = dUl * dUl;
  float ulGlow = dUl2 * dUl2 * dUl;
  col += vec3(0.0028, 0.0072, 0.0165) * ulGlow;

  // 硬性上限：保证整片夜空保持深沉午夜黑蓝，绝不漂白点阵与触发 Bloom
  col = min(col, vec3(0.024));

  gl_FragColor = vec4(col, 1.0);
}
