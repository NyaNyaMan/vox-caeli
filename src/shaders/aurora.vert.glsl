uniform float uTime;
uniform float uChoirSwell;

varying vec2 vUv;
varying float vViewDist;

void main() {
  vUv = uv;
  vec3 pos = position;
  // 随高音/合唱包络平滑拉升垂直极光高度（1.0x ~ 1.65x）
  float heightScale = 1.0 + clamp(uChoirSwell, 0.0, 1.6) * 0.55;
  pos.y = -2.0 + (pos.y + 2.0) * heightScale;
  // 极轻微的微风呼吸摆动
  float sway = sin(uv.x * 7.5 + uTime * 0.45) * 2.4 * uv.y;
  pos.z += sway;

  vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
  vViewDist = max(-mvPosition.z, 1.0);
  gl_Position = projectionMatrix * mvPosition;
}
