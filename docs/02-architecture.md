# 02 · 系统架构、目录规范与接口契约

## 1. 系统分层架构

```mermaid
flowchart TB
    subgraph FE["Frontend (Vite + Vanilla TS + Three.js)"]
        UI["HUD & F2 Panel (DOM/CSS)"]
        APP["App State & Hotkeys"]
        AUDIO["AudioSourceProvider (Local / SystemSync / Future Cloud)"]
        CAM["FlightCameraController (3rd-order Damping + Terrain Clearance)"]
        SCENE["StratoWaveScene (Dual Points + Waterfall Texture + Aurora + Wind + Bloom)"]
        UI --> APP
        APP --> AUDIO
        AUDIO -->|"AudioFrame (64~128 bins + lowMidRms)"| SCENE
        AUDIO -->|"lowMidRms"| CAM
        CAM --> SCENE
    end

    subgraph IPC["Tauri v2 IPC Bridge"]
        CMD["Commands (invoke)"]
        CHAN["60Hz Channel<SpectrumPayload>"]
        EVT["Tauri Events (SMTC / Tray / Visibility)"]
        ASSET["Asset Protocol (Local Audio Streaming)"]
    end

    subgraph BE["Rust Backend (src-tauri)"]
        META["metadata.rs (lofty tag scanner)"]
        STORE["storage.rs (playlist + presets JSON)"]
        WASAPI["loopback/ (wasapi thread + realfft 60Hz)"]
        SMTC["smtc/ (WinRT SMTC listener & control)"]
        TRAY["tray.rs (System Tray & Window Sleep)"]
    end

    AUDIO <--> CMD
    AUDIO <--> ASSET
    WASAPI --> CHAN
    SMTC --> EVT
    TRAY --> EVT
    CMD --> META
    CMD --> STORE
    CMD --> WASAPI
    CMD --> SMTC
```

---

## 2. 规划目录结构

```text
d:\325\
├── README.md
├── 新建 文本文档.txt                 # 原始需求输入（保留不改）
├── docs\
│   ├── 01-project-charter.md
│   ├── 02-architecture.md
│   └── 03-roadmap.md
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── src\
│   ├── main.ts                      # 入口与模块装配
│   ├── types\
│   │   ├── audio.ts                 # AudioSourceProvider / Track / AudioFrame 契约
│   │   ├── tuning.ts                # VisualTuningParams 与预设结构
│   │   └── ipc.ts                   # 前后端 IPC Payload 类型
│   ├── audio\
│   │   ├── AudioSourceManager.ts    # 双音源统一调度与 FFT 快起缓落阻尼
│   │   ├── LocalAudioProvider.ts    # Asset Protocol + <audio> + Web Audio AnalyserNode
│   │   ├── SystemSyncProvider.ts    # Tauri Channel 接收 + SMTC 同步/反控
│   │   └── waveformDecoder.ts       # 阶段三：本地整曲异步峰值解码
│   ├── scene\
│   │   ├── StratoWaveScene.ts       # WebGLRenderer / EffectComposer / 休眠控制
│   │   ├── DualTerrainLayer.ts      # 双层 50k 点阵网格 + 128x128 瀑布流 DataTexture
│   │   ├── AuroraCurtain.ts         # 阶段三：中远景极光频谱光幕
│   │   ├── WindStreaks.ts           # 阶段三：3D 破风气流丝线
│   │   ├── StarSkyDome.ts           # 远景星点天际线背景
│   │   └── terrainMath.ts           # 与 GLSL 严格同源的 CPU 基础山脉高度函数
│   ├── shaders\
│   │   ├── mountain.vert.glsl       # 上层主山脉顶点着色（FBM + 瀑布流 + 伪景深点径）
│   │   ├── mountain.frag.glsl       # 上层片元着色（海拔/能量色带 + 散景柔化 + Exp2雾）
│   │   ├── datum.vert.glsl          # 下层基准底板顶点着色（严格 XZ 对齐）
│   │   ├── datum.frag.glsl          # 下层片元着色（亮度硬钳位于 Bloom 阈值以下）
│   │   ├── aurora.vert.glsl         # 阶段三：极光光幕
│   │   └── aurora.frag.glsl
│   ├── camera\
│   │   └── FlightCameraController.ts # 三阶阻尼四机位状态机 + 防穿模 + RMS速度/FOV联动
│   ├── tuning\
│   │   ├── tuningDefaults.ts        # F2 参数默认值、范围与预设读写
│   │   └── TuningPanel.ts           # F2 实时滑块面板（DOM 与渲染解耦）
│   ├── hud\
│   │   ├── HudController.ts         # 无框悬浮极简排版、绝对水平布局、纯净模式 5s 淡出、快捷键
│   │   ├── LeftDock.ts              # 左边缘无框悬浮：音源切换、进程选择、极简曲目列表 / SMTC 封面与信息
│   │   └── RightWaveform.ts         # 右边缘无框悬浮：1px 极简整曲波形 / 联动实时脉冲波形
│   └── styles\
│       ├── main.css
│       ├── hud.css                  # 冷白细体无衬线 + 轻暗阴影 + 1px 参考线（零厚重底板与毛玻璃）
│       └── tuning.css
└── src-tauri\
    ├── Cargo.toml
    ├── tauri.conf.json
    ├── capabilities\
    │   └── default.json
    └── src\
        ├── main.rs
        ├── lib.rs
        ├── commands\
        │   ├── mod.rs
        │   ├── library.rs           # 扫描目录 / 读取文件元数据 / 歌单读写
        │   └── sync.rs              # 音频进程列表 / 启动停止 WASAPI / SMTC 反控
        ├── metadata.rs              # lofty 音频标签解析
        ├── storage.rs               # app_config_dir 歌单与配置持久化
        ├── loopback\
        │   ├── mod.rs               # 独立线程 WASAPI Loopback + 降采样 + realfft
        │   └── process.rs           # 活跃音频会话进程枚举
        ├── smtc\
        │   └── mod.rs               # WinRT SMTC 状态/封面读取与事件推送
        └── tray.rs                  # 阶段四：系统托盘与最小化休眠
```

---

## 3. 核心 TypeScript 接口契约

### 3.1 `AudioSourceProvider`（可扩展音源统一抽象）

```ts
export type AudioSourceKind = 'local' | 'system-sync' | string;

export type PlayMode = 'sequence' | 'loop-one' | 'shuffle';

export interface TrackMetadata {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  sourceKind: AudioSourceKind;
  /** 本地文件绝对路径，或未来 Subsonic/Navidrome 的流 URL */
  uri: string;
  coverDataUrl?: string;
}

export interface PlaybackState {
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  volume: number; // 0.0 ~ 1.0
  playMode: PlayMode;
  canSeek: boolean;
  canSwitchTrack: boolean;
}

export interface AudioFrame {
  /** 归一化后的频谱段（固定 128 段，0.0 ~ 1.0） */
  bins: Float32Array;
  /** 平滑后的中低频 RMS（用于巡航速度与 FOV 情绪联动） */
  lowMidRms: number;
  /** 全频段瞬时总能量 */
  energy: number;
  /** 峰值能量 */
  peak: number;
  /** 采样时间戳 (ms) */
  timestamp: number;
}

export interface AudioSourceProvider {
  readonly id: string;
  readonly kind: AudioSourceKind;
  readonly displayName: string;

  activate(): Promise<void>;
  deactivate(): Promise<void>;
  dispose(): void;

  /** 每帧由渲染循环拉取当前平滑前的原始/或最新帧 */
  getLatestFrame(out: AudioFrame): boolean;

  play(): Promise<void>;
  pause(): Promise<void>;
  togglePlay(): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  seek?(timeSec: number): Promise<void>;
  setVolume?(volume: number): Promise<void>;
  setPlayMode?(mode: PlayMode): void;

  onTrackChange(cb: (track: TrackMetadata | null) => void): () => void;
  onPlaybackStateChange(cb: (state: PlaybackState) => void): () => void;
  onWaveformReady?(cb: (peaks: Float32Array) => void): () => void;
}
```

### 3.2 `VisualTuningParams`（`F2` 调参面板 13 项核心参数契约）

```ts
export type DatumMode = 'flat' | 'gentle-ripple';

export type DensityPreset = 'low' | 'medium' | 'high';

export interface VisualTuningParams {
  // 巡航与相机
  flightSpeed: number;          // 默认 18.0   | 范围 6.0 ~ 45.0   | 步进 0.5
  maxRollDeg: number;           // 默认 18.0   | 范围 0.0 ~ 25.0   | 步进 0.5
  dynamicFovStrength: number;   // 默认 1.0    | 范围 0.0 ~ 2.0    | 步进 0.05

  // 地形与频谱响应
  mountainBaseHeight: number;   // 默认 28.0   | 范围 8.0 ~ 60.0   | 步进 1.0
  spectrumSensitivity: number;  // 默认 1.35   | 范围 0.2 ~ 3.5    | 步进 0.05
  spectrumReleaseDamping: number; // 默认 0.88 | 范围 0.50 ~ 0.98  | 步进 0.01

  // 双层点阵形态
  upperPointSize: number;       // 默认 2.8    | 范围 1.0 ~ 6.0    | 步进 0.1
  lowerOpacity: number;         // 默认 0.22   | 范围 0.05 ~ 0.35  | 步进 0.01
  layerVerticalGap: number;     // 默认 14.0   | 范围 4.0 ~ 36.0   | 步进 0.5
  datumMode: DatumMode;         // 默认 'flat' | 'flat' | 'gentle-ripple'

  // 大气与后处理
  fogDensity: number;           // 默认 0.0042 | 范围 0.001 ~ 0.012 | 步进 0.0002
  bloomStrength: number;        // 默认 0.65   | 范围 0.0 ~ 1.8    | 步进 0.05
  bloomThreshold: number;       // 默认 0.72   | 范围 0.30 ~ 1.0   | 步进 0.02
}

export interface AppSettings {
  fpsCap: 30 | 60;
  density: DensityPreset;       // low: ~22k, medium: ~50k, high: ~90k 点/层
  autoHideHud: boolean;         // 纯净飞行模式：鼠标静止 5 秒淡出
  activePresetName: string;
}
```

---

## 4. 关键渲染与数学设计

### 4.1 双层点阵无限循环网格（2 次 Draw Call）

- 网格由 `N × M` 规则顶点组成（如默认 `medium` 为 `224 × 224 = 50,176` 点/层），覆盖相机前方与周侧固定世界范围（例如 `420 × 420` 单位）。
- **无限滚卷锚定（Grid Snapping）**：每帧将点阵网格中心对齐到相机 XZ 坐标的整数倍步长 `cellSize` 上（`snapX = floor(camX / cellSize) * cellSize`），顶点着色器再依据真实世界坐标 `(worldX, worldZ)` 采样 FBM 噪声，实现**点阵绝对稳固不抖动**的无限飞行地形。

### 4.2 GPU / CPU 地形高度同源策略

- `src/scene/terrainMath.ts` 与 `src/shaders/mountain.vert.glsl` 共享同一套确定性 2D 梯度/Value 噪声 + 4 层 FBM 数学公式、固定频率矩阵、山脊锐化曲线（`1.0 - abs(noise)` 的山脊塑形）及 `mountainBaseHeight`。
- `FlightCameraController` 在预测点 `(camX, camZ)` 及前方预瞄点 `(camX + fwdX * lookAhead, camZ + fwdZ * lookAhead)` 采样 `sampleTerrainHeight(x, z)`，保证相机始终处于 `max(terrainY + minClearance, targetAltitude)` 以上，彻底杜绝穿模。

### 4.3 `128 × 128` FFT 历史瀑布流纹理

- `DataTexture` 格式为 `THREE.RedFormat` / `THREE.UnsignedByteType`（或 `RGBAFormat` 仅用 R 通道以兼容所有 WebGL2 核显驱动），尺寸 `128 × 128`。
- 使用环形行索引 `uWaterfallHead`（每帧加 `1/128`）：当前帧阻尼平滑后的 128 段频谱只写入 `headRow` 这一行并标记 `needsUpdate = true`，避免每帧搬运整张纹理。
- `AudioSourceManager` 执行**非对称时间阻尼**：
  - 上升沿（Attack）：快速响应（例如 `lerpFactor = 0.45`），鼓点与强音起得利落；
  - 下降沿（Release）：受 `spectrumReleaseDamping` 控制，呈指数舒缓回落。
- 顶点着色器按世界 Z（或沿巡航后方距离 `distFromFront`）映射纹理 `V` 坐标 `(uWaterfallHead - uvY)`，按 `X` 频段分布采样能量，驱动山脊抬升与热力着色，呈现声浪顺山势远去的极光波纹感。

### 4.4 Bloom 阈值隔离与着色器级伪前景散景

- **下层底板隔离**：`datum.frag.glsl` 传入 `uBloomThreshold`，对输出 RGB 执行严格亮度上限钳制：
  `color = min(color, vec3(uBloomThreshold * 0.52));`
  配合 `uLowerOpacity ∈ [0.15, 0.30]`，确保下层雷达基准面清透锐利、绝不与上层辉光糊成一团。
- **伪前景散景**：在 `mountain.vert.glsl` 中计算点到相机距离 `viewDist = -mvPosition.z`；当 `viewDist < nearFadeEnd` 时适当放大 `gl_PointSize`（近处掠过的光点变大）；在 `mountain.frag.glsl` 中根据 `vNearFactor` 放宽 `smoothstep` 边缘羽化半径并衰减 `alpha`，零全屏 Pass 成本营造低空破风散景。

### 4.5 UI 样式实现铁律（Frameless Minimalist Overlay）

- **结构与排版**：仅使用左右边缘悬浮的细长冷白色无衬线文字（配合极轻暗色 `text-shadow` 保证在亮峰上方的可读性）与 `1px` 极细半透明参考线；**主界面禁止使用厚重底板、卡片阴影或大面积 `backdrop-filter` 毛玻璃**。
- **视野与禁忌**：默认态保持画面 **90% 以上完全通透无遮挡**；严禁任何拟物座舱壳体、风挡支柱、荧光绿配色、扫描线、雷达圆盘及屏幕中央准星/地平仪/俯仰梯。

---

## 5. Tauri v2 IPC 与 Rust 后端契约

| 阶段 | Command / Channel / Event | 方向 | 职责说明 |
| :--- | :--- | :--- | :--- |
| **阶段一** | `scan_audio_folder(path: String)` | FE → BE | 递归扫描 `.flac/.mp3/.wav/.ogg/.m4a` 并用 `lofty` 提取元数据 |
| **阶段一** | `inspect_audio_files(paths: Vec<String>)` | FE → BE | 批量解析拖拽传入的文件或文件夹路径列表 |
| **阶段一** | `load_tuning_presets` / `save_tuning_presets` | FE ↔ BE | 将 `F2` 调参预设与软件设置持久化到 `app_config_dir` |
| **阶段二** | `list_audio_sessions()` | FE → BE | 枚举当前活跃音频输出会话（进程名、PID、窗口标题） |
| **阶段二** | `start_system_capture(pid: Option<u32>, channel: Channel<SpectrumPacket>)` | FE → BE | 启动 `wasapi` Loopback 线程并按 60Hz 推送 128 段频谱 + RMS |
| **阶段二** | `stop_system_capture()` | FE → BE | 优雅终止采集线程并释放 COM 资源 |
| **阶段二** | `smtc_get_current()` / `smtc_control(action)` | FE ↔ BE | 获取当前媒体信息/封面并反控播放/暂停/上下曲 |
| **阶段二** | `smtc://session-updated` (Event) | BE → FE | 媒体切歌、状态或封面变化时主动通知前端 |
| **阶段三** | `load_playlist` / `save_playlist` | FE ↔ BE | 本地歌单与播放历史持久化 |
| **阶段四** | `tray://action` / `window://sleep-state` | BE ↔ FE | 托盘菜单控制与最小化休眠状态联动 |
