import * as THREE from 'three';
import skyVert from '../shaders/sky.vert.glsl?raw';
import skyFrag from '../shaders/sky.frag.glsl?raw';
import type { VisualTuningParams } from '../types/tuning';

const STAR_COUNT = 1200;
const STAR_MIN_RADIUS = 1100;
const STAR_MAX_RADIUS = 1300;
/** 星点最低归一化高度：y >= -0.05 * radius，只铺满上半球及近地平线边际。 */
const STAR_MIN_NORMALIZED_Y = -0.05;
const SKY_DOME_RADIUS = 1400;

/**
 * 确定性伪随机生成星点（线性同余），避免每次刷新星图跳变。
 */
function buildStarGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array(STAR_COUNT * 3);
  let seed = 0x1a2b3c4d;

  const nextUnit = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };

  for (let i = 0; i < STAR_COUNT; i += 1) {
    const radius =
      STAR_MIN_RADIUS + nextUnit() * (STAR_MAX_RADIUS - STAR_MIN_RADIUS);
    const yNorm =
      STAR_MIN_NORMALIZED_Y + nextUnit() * (1 - STAR_MIN_NORMALIZED_Y);
    const azimuth = nextUnit() * Math.PI * 2;
    const horizontal = Math.sqrt(Math.max(0, 1 - yNorm * yNorm));

    positions[i * 3] = Math.cos(azimuth) * horizontal * radius;
    positions[i * 3 + 1] = yNorm * radius;
    positions[i * 3 + 2] = Math.sin(azimuth) * horizontal * radius;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geometry;
}

export class StarSkyDome {
  public readonly group = new THREE.Group();

  private readonly skyMaterial: THREE.ShaderMaterial;
  private readonly domeMesh: THREE.Mesh;
  private readonly starGeometry: THREE.BufferGeometry;
  private readonly starMaterial: THREE.PointsMaterial;
  private readonly stars: THREE.Points;

  constructor() {
    this.skyMaterial = new THREE.ShaderMaterial({
      vertexShader: skyVert,
      fragmentShader: skyFrag,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        uSkyHorizon: { value: new THREE.Color() },
        uSkyZenith: { value: new THREE.Color() },
      },
    });

    const domeGeometry = new THREE.SphereGeometry(SKY_DOME_RADIUS, 32, 20);
    this.domeMesh = new THREE.Mesh(domeGeometry, this.skyMaterial);
    this.domeMesh.renderOrder = -10;
    this.domeMesh.frustumCulled = false;

    this.starGeometry = buildStarGeometry();
    // 亮度压低（< 0.45），确保星点永不触发 Bloom 泛光
    this.starMaterial = new THREE.PointsMaterial({
      color: 0x6f86b8,
      size: 1.8,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.stars = new THREE.Points(this.starGeometry, this.starMaterial);
    this.stars.renderOrder = -9;
    this.stars.frustumCulled = false;

    this.group.add(this.domeMesh, this.stars);
  }

  update(cameraPos: THREE.Vector3, params: VisualTuningParams): void {
    this.group.position.copy(cameraPos);
    this.skyMaterial.uniforms.uSkyHorizon.value.set(params.palette.skyHorizon);
    this.skyMaterial.uniforms.uSkyZenith.value.set(params.palette.skyZenith);
  }

  dispose(): void {
    this.domeMesh.geometry.dispose();
    this.skyMaterial.dispose();
    this.starGeometry.dispose();
    this.starMaterial.dispose();
    this.group.clear();
  }
}
