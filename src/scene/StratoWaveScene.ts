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
import { AnamorphicLensFlarePass } from '../postprocessing/AnamorphicLensFlarePass';
import { AuroraCurtain } from './AuroraCurtain';
import { DualTerrainLayer } from './DualTerrainLayer';
import { HolographicSandboxFrame } from './HolographicSandboxFrame';
import { StarSkyDome } from './StarSkyDome';
import { WindStreaks } from './WindStreaks';

// Fixed distant 3D sky light direction aligned with the brightest rear aurora horizon peak
const WORLD_LIGHT_DIR = new THREE.Vector3(-0.08, 0.14, -1.0).normalize();

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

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
  private readonly lensFlarePass: AnamorphicLensFlarePass;
  private readonly vignettePass: ShaderPass;
  private pixelRatio: number;
  private viewportWidth: number;
  private viewportHeight: number;
  private diagnosticsEnabled = false;
  private lastFrameDrawCalls = 0;

  // Zero-GC camera yaw sweep tracking & fixed 3D sky light projection for anamorphic lens flare
  private readonly sweepCamFwd = new THREE.Vector3();
  private readonly auroraProjPos = new THREE.Vector3();
  private readonly flareSlopeColor = new THREE.Color('#00d9b8');
  private readonly flarePeakColor = new THREE.Color('#ff8826');
  private hasPrevSweepYaw = false;
  private prevSweepYaw = 0;
  private smoothSweepSpeed = 0;

  constructor(container: HTMLElement, initialParams: VisualTuningParams) {
    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.pixelRatio = dpr;
    this.viewportWidth = width;
    this.viewportHeight = height;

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

    const lensFlarePass = new AnamorphicLensFlarePass(
      Math.max(1, Math.floor(width * dpr)),
      Math.max(1, Math.floor(height * dpr)),
      initialParams.lensFlareMode
    );
    composer.addPass(lensFlarePass);
    this.lensFlarePass = lensFlarePass;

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
    this.lensFlarePass.setMode(params.lensFlareMode);
    this.vignettePass.uniforms.uVignetteStrength.value = params.vignetteStrength;
    this.sceneFog.color.set(params.palette.skyZenith);
    this.sceneFog.density = params.fogDensity;
    (this.scene.background as THREE.Color).set(params.palette.skyZenith);
  }

  render(dt: number, elapsedTime: number, frame: AudioFrame, params: VisualTuningParams): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.033) : 1 / 60;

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

    // 5) 天空球跟随相机，按需更新炫光扫镜角速度，渲染主 HDR Bloom -> 变形炫光 -> ACES/暗角管线
    this.skyDome.update(this.camera.position, params);
    if (params.lensFlareMode === 'off') {
      this.hasPrevSweepYaw = false;
      this.smoothSweepSpeed = 0;
    } else {
      this.camera.getWorldDirection(this.sweepCamFwd);
      const curYaw = Math.atan2(this.sweepCamFwd.x, -this.sweepCamFwd.z);
      let rawSweepSpeed = 0;
      if (!this.hasPrevSweepYaw) {
        this.prevSweepYaw = curYaw;
        this.hasPrevSweepYaw = true;
      } else {
        let deltaYaw = (curYaw - this.prevSweepYaw) % (Math.PI * 2);
        if (deltaYaw > Math.PI) deltaYaw -= Math.PI * 2;
        if (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;
        this.prevSweepYaw = curYaw;
        if (Math.abs(deltaYaw) <= 0.35) {
          rawSweepSpeed = Math.min(1.5, Math.abs(deltaYaw) / Math.max(0.001, safeDt));
        }
      }
      this.smoothSweepSpeed +=
        (rawSweepSpeed - this.smoothSweepSpeed) * (1 - Math.exp(-safeDt / 0.22));
      // Project fixed distant 3D sky light direction with strict forward-hemisphere anti-flip fade
      const cosAngle = this.sweepCamFwd.dot(WORLD_LIGHT_DIR);
      const facingFade = smoothstep01(0.25, 0.72, cosAngle);
      let lightUvX = 0.5;
      let lightUvY = 0.58;
      if (facingFade > 0.0005) {
        this.auroraProjPos
          .copy(this.camera.position)
          .addScaledVector(WORLD_LIGHT_DIR, 1000.0)
          .project(this.camera);
        lightUvX = this.auroraProjPos.x * 0.5 + 0.5;
        lightUvY = this.auroraProjPos.y * 0.5 + 0.5;
      }
      this.flareSlopeColor.set(params.palette.slopeColor);
      this.flarePeakColor.set(params.palette.peakColor);
      this.lensFlarePass.setFrameData(
        safeDt,
        this.smoothSweepSpeed,
        lightUvX,
        lightUvY,
        facingFade,
        frame.choirSwell,
        this.flareSlopeColor,
        this.flarePeakColor
      );
    }

    if (this.diagnosticsEnabled) {
      this.renderer.info.autoReset = false;
      this.renderer.info.reset();
      this.composer.render();
      this.lastFrameDrawCalls = this.renderer.info.render.calls;
    } else {
      this.composer.render();
    }
  }

  onResumeFromSleep(): void {
    this.hasPrevSweepYaw = false;
    this.smoothSweepSpeed = 0;
    this.lensFlarePass.resetTemporalHistory();
  }

  setDiagnosticsEnabled(enabled: boolean): void {
    this.diagnosticsEnabled = enabled;
    if (!enabled) {
      this.renderer.info.autoReset = true;
      this.lastFrameDrawCalls = 0;
    }
  }

  getDiagnosticsSnapshot(): {
    drawCalls: number;
    geometries: number;
    textures: number;
    width: number;
    height: number;
    pixelRatio: number;
  } {
    const mem = this.renderer.info.memory;
    return {
      drawCalls: this.lastFrameDrawCalls,
      geometries: mem.geometries,
      textures: mem.textures,
      width: this.viewportWidth,
      height: this.viewportHeight,
      pixelRatio: this.pixelRatio,
    };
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
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
    this.viewportWidth = w;
    this.viewportHeight = h;
    if (nextDpr !== this.pixelRatio) {
      this.pixelRatio = nextDpr;
      this.renderer.setPixelRatio(nextDpr);
      this.composer.setPixelRatio(nextDpr);
    }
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
    this.lensFlarePass.dispose();
    this.vignettePass.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
