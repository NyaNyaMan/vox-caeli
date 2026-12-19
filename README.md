# StratoWave

灵感源自《皇牌空战 8》内置音乐播放器的轻量级 Windows 桌面音乐播放器与 3D 音频可视化应用：在极低 CPU/GPU 占用下，呈现“乘着风低空飞跃双层发光点阵群山”的沉浸式听歌体验，同时支持**本地无损直放**与**网易云 / Apple Music / Spotify / 浏览器外部联动**。

> **当前状态**：立项完成（待确认后启动 **阶段一：核心原型与试飞**）

---

## 锁定技术栈

| 分层 | 选型 | 说明 |
| :--- | :--- | :--- |
| **桌面壳与后端** | Tauri v2 (`tauri-cli 2.11.4`) + Rust (`1.98.1`, `x86_64-pc-windows-msvc`) | 低内存桌面壳，原生调度 Windows 音频捕获与系统媒体控制 |
| **前端构建与 UI** | Vite + 原生 TypeScript + 模块化 DOM/CSS（`pnpm 12.4.1`） | 零前端 UI 框架开销，与 60 FPS Three.js 渲染循环完全解耦 |
| **3D 引擎与音频** | Three.js（自定义 GLSL Shader、2 次 Draw Call 双层 `THREE.Points`）+ Web Audio API | 全地形 GPU 点阵着色，核显亦可稳跑 60 FPS |
| **Rust 音频/系统能力** | `lofty`（元数据）、`wasapi`（Loopback/进程捕获）、`realfft`/`rustfft`（60Hz FFT）、`smtc-suite` / WinRT SMTC | 本地标签扫描 + 外部单应用音频抓取与反控 |

---

## 已验证本机开发环境

- **Node.js**: `v24.19.0`
- **pnpm**: `12.4.1`
- **Rust / Cargo**: `1.98.1` (`stable-x86_64-pc-windows-msvc`)
- **Tauri CLI**: `2.11.4`
- **WebView2 Runtime**: `159.0.4402.55`
- **OS**: Windows Build `26300`（支持进程级 WASAPI Loopback 与 SMTC）

---

## 立项文档索引

1. [01-project-charter.md](docs/01-project-charter.md) — 项目立项章程、需求规格与硬性架构红线
2. [02-architecture.md](docs/02-architecture.md) — 系统分层架构、目录规范、TS 接口契约与 Shader/IPC 设计
3. [03-roadmap.md](docs/03-roadmap.md) — 四阶段交付路线图、试飞验收标准与风险应对清单
4. [新建 文本文档.txt](新建%20文本文档.txt) — 原始需求输入（保留原文未改动）
