import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import vignetteVert from '../shaders/vignetteOutput.vert.glsl?raw';
import vignetteFrag from '../shaders/vignetteOutput.frag.glsl?raw';
import type { AudioFrame } from '../types/audio';
import type { VisualTuningParams } from '../types/tuning';
import { FlightCameraController } from '../camera/FlightCameraController';
import { AuroraCurtain } from './AuroraCurtain';
import { DualTerrainLayer } from './DualTerrainLayer';
import { HolographicSandboxFrame } from './HolographicSandboxFrame';
import { StarSkyDome } from './StarSkyDome';
import { WindStreaks } from './WindStreaks';

export class StratoWaveScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly sceneFog: THREE.FogExp2;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly skyDome: StarSkyDome;
  private readonly terrain: DualTerrainLayer;
  private readonly sandboxFrame: HolographicSandboxFrame;
  private readonly aurora: AuroraCurtain;
  private readonly windStreaks: WindStreaks;
  private readonly flightCamera: FlightCameraController;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly vignettePass: ShaderPass;
  private readonly pixelRatio: number;

  constructor(container: HTMLElement, initialParams: VisualTuningParams) {
    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.pixelRatio = dpr;

    const renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      alpha: false,
    });
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x02050d, 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#02050d');
    const sceneFog = new THREE.FogExp2('#02050d', initialParams.fogDensity);
    scene.fog = sceneFog;
    this.scene = scene;
    this.sceneFog = sceneFog;
    const camera = new THREE.PerspectiveCamera(54, width / height, 0.5, 2200);
    this.camera = camera;

    const skyDome = new StarSkyDome();
    const terrain = new DualTerrainLayer(initialParams.density);
    const sandboxFrame = new HolographicSandboxFrame();
    const aurora = new AuroraCurtain(terrain.getWaveTexture(), terrain.getTexSize());
    const windStreaks = new WindStreaks();
    scene.add(skyDome.group);
    scene.add(aurora.mesh);
    scene.add(sandboxFrame.lines);
    scene.add(terrain.group);
    scene.add(windStreaks.lines);
    this.skyDome = skyDome;
    this.terrain = terrain;
    this.sandboxFrame = sandboxFrame;
    this.aurora = aurora;
    this.windStreaks = windStreaks;
    this.flightCamera = new FlightCameraController(camera);

    const hdrTarget = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(width * dpr)),
      Math.max(1, Math.floor(height * dpr)),
      { type: THREE.HalfFloatType, format: THREE.RGBAFormat }
    );
    const composer = new EffectComposer(renderer, hdrTarget);

    const renderPass = new RenderPass(scene, camera);
    composer.addPass(renderPass);

    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      initialParams.bloomStrength,
      0.42,
      initialParams.bloomThreshold
    );
    composer.addPass(bloomPass);
    this.bloomPass = bloomPass;

    const vignettePass = new ShaderPass({
      uniforms: {
        tDiffuse: { value: null },
        uVignetteStrength: { value: initialParams.vignetteStrength },
      },
      vertexShader: vignetteVert,
      fragmentShader: vignetteFrag,
    });
    composer.addPass(vignettePass);
    this.vignettePass = vignettePass;

    composer.setSize(width, height);
    this.composer = composer;

    this.applyTuning(initialParams);
  }

  applyTuning(params: VisualTuningParams): void {
    this.terrain.setDensity(params.density);
    this.bloomPass.strength = params.bloomStrength;
    this.bloomPass.threshold = params.bloomThreshold;
    this.vignettePass.uniforms.uVignetteStrength.value = params.vignetteStrength;
    this.sceneFog.color.set(params.palette.skyZenith);
    this.sceneFog.density = params.fogDensity;
    (this.scene.background as THREE.Color).set(params.palette.skyZenith);
  }

  render(dt: number, elapsedTime: number, frame: AudioFrame, params: VisualTuningParams): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0.016;

    // 1) 先推进波浪历史纹理与柱状排高度，确保 CPU 防穿模查询拿到最新高度
    this.terrain.update(safeDt, elapsedTime, frame, params, this.pixelRatio);

    // 2) 更新导演分镜相机并执行硬性防穿模净空约束
    this.flightCamera.update(safeDt, elapsedTime, frame, params, (x, z, r) =>
      this.terrain.sampleMaxWaveHeightNear(x, z, r, params.peakScale)
    );
    this.terrain.setCameraAltitude(this.camera.position.y);

    // 3) 更新全息沙盘线框、极光光幕（高音/合唱拉升）与破风气流丝线
    const choirDrive = Math.max(
      0,
      Math.min(1.6, frame.choirSwell * Math.max(0, Math.min(2.0, params.choirSkyBreath)))
    );
    this.sandboxFrame.update(params);
    this.aurora.update(elapsedTime, this.terrain.getHeadRow(), choirDrive, params);
    this.windStreaks.update(safeDt, frame, params);

    // 4) Bloom 柔和交响呼吸（克制增亮与轻微下探阈值，退潮自动收紧）
    this.bloomPass.strength = Math.min(1.65, params.bloomStrength + Math.min(0.22, choirDrive * 0.14));
    this.bloomPass.threshold = Math.max(
      0.35,
      params.bloomThreshold - Math.min(0.065, choirDrive * 0.048)
    );

    // 5) 天空球跟随相机并渲染 HDR Bloom 管线
    this.skyDome.update(this.camera.position, params);
    this.composer.render();
  }

  nextCameraShot(): void {
    this.flightCamera.triggerNextShot();
  }

  setCameraLookInput(x: number, y: number): void {
    this.flightCamera.setRightStickInput(x, y);
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloomPass.resolution.set(w, h);
  }

  getCamera(): THREE.PerspectiveCamera {
    return this.camera;
  }

  getDomElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  dispose(): void {
    this.skyDome.dispose();
    this.aurora.dispose();
    this.sandboxFrame.dispose();
    this.terrain.dispose();
    this.windStreaks.dispose();
    this.bloomPass.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
