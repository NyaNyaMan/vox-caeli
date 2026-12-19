uniform float uTime;

varying vec2 vUv;
varying float vViewDist;

void main() {
  vUv = uv;
  vec3 pos = position;
  // 极轻微的微风呼吸摆动
  float sway = sin(uv.x * 7.5 + uTime * 0.45) * 2.4 * uv.y;
  pos.z += sway;

  vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
  vViewDist = max(-mvPosition.z, 1.0);
  gl_Position = projectionMatrix * mvPosition;
}
