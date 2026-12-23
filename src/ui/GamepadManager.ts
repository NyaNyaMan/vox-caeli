import type { InputIconMode } from '../types/tuning';
import type { ActiveInputKind } from './AcGlyphIcons';

const STICK_DEADZONE = 0.24;
const TRIGGER_THRESHOLD = 0.15;
const DAS_MS = 360;
const ARR_MS = 85;
const SEEK_REPEAT_MS = 80;
const MOUSE_WAKE_DIST_PX = 8;

const PLAYSTATION_ID_RE = /dualsense|dualshock|sony|playstation|054c/i;

export interface GamepadActionHandlers {
  isOptionsOpen: () => boolean;
  onIconKindChange: (kind: ActiveInputKind) => void;
  onCameraLook: (x: number, y: number) => void;

  // Player mode
  onTogglePlay: () => void;
  onToggleHud: () => void;
  onCycleLoop: () => void;
  onToggleShuffle: () => void;
  onTrackStep: (dir: 1 | -1) => void;
  onHorizontalStep?: (dir: 1 | -1) => void;
  onAnalogSeek: (deltaSec: number) => void;
  onCycleCameraMode: (dir: 1 | -1) => void;
  onOpenOptions: () => void;

  // | OPTIONS | mode
  onOptionsTab: (dir: 1 | -1) => void;
  onOptionsMove: (dir: 1 | -1) => void;
  onOptionsAdjust: (dir: 1 | -1) => void;
  onOptionsConfirm: () => void;
  onOptionsResetTab: () => void;
  onOptionsBack: () => void;
  onCloseOptions: () => void;
}

interface DirRepeatState {
  held: boolean;
  nextFireMs: number;
}

function createDirState(): DirRepeatState {
  return { held: false, nextFireMs: 0 };
}

function rescaleStick(raw: number): number {
  const abs = Math.abs(raw);
  if (abs <= STICK_DEADZONE) return 0;
  const norm = Math.min(1, (abs - STICK_DEADZONE) / (1 - STICK_DEADZONE));
  return Math.sign(raw) * Math.pow(norm, 1.35);
}

function detectBrand(pad: Gamepad): 'xbox' | 'playstation' {
  return PLAYSTATION_ID_RE.test(pad.id) ? 'playstation' : 'xbox';
}

/**
 * Native Web Gamepad API engine with console-grade DAS (360ms) / ARR (85ms) repeat,
 * analog LT/RT variable-rate seeking, right-stick camera look nudge, focus safety,
 * and automatic Xbox / PlayStation / Keyboard glyph detection.
 */
export class GamepadManager {
  private readonly handlers: GamepadActionHandlers;
  private readonly abortController = new AbortController();

  private iconMode: InputIconMode = 'auto';
  private lastDevice: ActiveInputKind = 'keyboard';
  private emittedKind: ActiveInputKind = 'keyboard';
  private focused = true;
  private lastMouseX: number | null = null;
  private lastMouseY: number | null = null;

  private prevButtons = new Map<number, boolean>();
  private readonly dirUp = createDirState();
  private readonly dirDown = createDirState();
  private readonly dirLeft = createDirState();
  private readonly dirRight = createDirState();

  private prevLtHeld = false;
  private prevRtHeld = false;
  private lastSeekTickMs = 0;
  private disposed = false;

  constructor(handlers: GamepadActionHandlers) {
    this.handlers = handlers;
    this.focused = typeof document !== 'undefined' ? document.hasFocus() : true;
    this.bindEvents();
  }

  setIconMode(mode: InputIconMode): void {
    if (this.iconMode === mode) return;
    this.iconMode = mode;
    this.syncIconKind(true);
  }

  getActiveIconKind(): ActiveInputKind {
    if (this.iconMode === 'auto') {
      return this.lastDevice;
    }
    return this.iconMode;
  }

  private bindEvents(): void {
    const signal = this.abortController.signal;

    window.addEventListener('blur', this.handleBlur, { signal });
    window.addEventListener('focus', this.handleFocus, { signal });
    window.addEventListener('keydown', this.handleKeyboardActivity, { signal, passive: true });
    window.addEventListener('pointerup', this.handleKeyboardActivity, { signal, passive: true });
    window.addEventListener('mousemove', this.handleMouseMove, { signal, passive: true });
    window.addEventListener('gamepaddisconnected', this.handleGamepadDisconnected, { signal });
  }

  private readonly handleBlur = (): void => {
    this.focused = false;
    this.resetHeldState();
    this.handlers.onCameraLook(0, 0);
  };

  private readonly handleFocus = (): void => {
    this.focused = true;
  };

  private readonly handleKeyboardActivity = (): void => {
    this.lastDevice = 'keyboard';
    this.syncIconKind(false);
  };

  private readonly handleMouseMove = (event: MouseEvent): void => {
    if (this.lastMouseX === null || this.lastMouseY === null) {
      this.lastMouseX = event.clientX;
      this.lastMouseY = event.clientY;
      return;
    }
    const dx = event.clientX - this.lastMouseX;
    const dy = event.clientY - this.lastMouseY;
    if (dx * dx + dy * dy >= MOUSE_WAKE_DIST_PX * MOUSE_WAKE_DIST_PX) {
      this.lastMouseX = event.clientX;
      this.lastMouseY = event.clientY;
      this.lastDevice = 'keyboard';
      this.syncIconKind(false);
    }
  };

  private readonly handleGamepadDisconnected = (): void => {
    if (!this.pickActivePad()) {
      this.resetHeldState();
      this.handlers.onCameraLook(0, 0);
      this.lastDevice = 'keyboard';
      this.syncIconKind(false);
    }
  };

  private syncIconKind(force: boolean): void {
    const next = this.getActiveIconKind();
    if (force || next !== this.emittedKind) {
      this.emittedKind = next;
      this.handlers.onIconKindChange(next);
    }
  }

  private resetHeldState(): void {
    this.prevButtons.clear();
    this.dirUp.held = false;
    this.dirDown.held = false;
    this.dirLeft.held = false;
    this.dirRight.held = false;
    this.prevLtHeld = false;
    this.prevRtHeld = false;
  }

  private pickActivePad(): Gamepad | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return null;
    }
    const pads = navigator.getGamepads();
    let firstConnected: Gamepad | null = null;
    for (let i = 0; i < pads.length; i += 1) {
      const pad = pads[i];
      if (!pad || !pad.connected) continue;
      if (!firstConnected) firstConnected = pad;
      const anyActive =
        pad.buttons.some((b) => b && b.value > TRIGGER_THRESHOLD) ||
        pad.axes.some((a) => Math.abs(a) > STICK_DEADZONE);
      if (anyActive) {
        return pad;
      }
    }
    return firstConnected;
  }

  private buttonValue(pad: Gamepad, index: number): number {
    const btn = pad.buttons[index];
    return btn ? btn.value : 0;
  }

  private isPressed(pad: Gamepad, index: number): boolean {
    const btn = pad.buttons[index];
    return Boolean(btn && (btn.pressed || btn.value > TRIGGER_THRESHOLD));
  }

  private consumeRising(pad: Gamepad, index: number): boolean {
    const now = this.isPressed(pad, index);
    const prev = this.prevButtons.get(index) === true;
    this.prevButtons.set(index, now);
    return now && !prev;
  }

  private stepRepeat(state: DirRepeatState, active: boolean, nowMs: number): boolean {
    if (!active) {
      state.held = false;
      state.nextFireMs = 0;
      return false;
    }
    if (!state.held) {
      state.held = true;
      state.nextFireMs = nowMs + DAS_MS;
      return true;
    }
    if (nowMs >= state.nextFireMs) {
      state.nextFireMs = nowMs + ARR_MS;
      return true;
    }
    return false;
  }

  update(nowMs: number, dt: number): void {
    if (this.disposed) return;
    if (!this.focused || document.hidden) {
      this.resetHeldState();
      this.handlers.onCameraLook(0, 0);
      return;
    }

    const pad = this.pickActivePad();
    if (!pad) {
      this.resetHeldState();
      this.handlers.onCameraLook(0, 0);
      return;
    }

    // Detect any real gamepad activity to switch glyphs seamlessly
    const lxRaw = pad.axes[0] ?? 0;
    const lyRaw = pad.axes[1] ?? 0;
    const rxRaw = pad.axes[2] ?? 0;
    const ryRaw = pad.axes[3] ?? 0;

    const anyInput =
      pad.buttons.some((b) => b && (b.pressed || b.value > TRIGGER_THRESHOLD)) ||
      Math.abs(lxRaw) > STICK_DEADZONE ||
      Math.abs(lyRaw) > STICK_DEADZONE ||
      Math.abs(rxRaw) > STICK_DEADZONE ||
      Math.abs(ryRaw) > STICK_DEADZONE;

    if (anyInput) {
      const brand = detectBrand(pad);
      if (this.lastDevice !== brand) {
        this.lastDevice = brand;
        this.syncIconKind(false);
      }
    }

    const optionsOpen = this.handlers.isOptionsOpen();

    // Directions combining D-pad (12..15) + Left Stick (axes 0..1)
    const upActive = this.isPressed(pad, 12) || lyRaw < -STICK_DEADZONE;
    const downActive = this.isPressed(pad, 13) || lyRaw > STICK_DEADZONE;
    const leftActive = this.isPressed(pad, 14) || lxRaw < -STICK_DEADZONE;
    const rightActive = this.isPressed(pad, 15) || lxRaw > STICK_DEADZONE;

    const fireUp = this.stepRepeat(this.dirUp, upActive, nowMs);
    const fireDown = this.stepRepeat(this.dirDown, downActive, nowMs);
    const fireLeft = this.stepRepeat(this.dirLeft, leftActive, nowMs);
    const fireRight = this.stepRepeat(this.dirRight, rightActive, nowMs);

    // Rising-edge buttons
    const pressA = this.consumeRising(pad, 0);
    const pressB = this.consumeRising(pad, 1);
    const pressX = this.consumeRising(pad, 2);
    const pressY = this.consumeRising(pad, 3);
    const pressLb = this.consumeRising(pad, 4);
    const pressRb = this.consumeRising(pad, 5);
    const pressMenu = this.consumeRising(pad, 9);

    if (optionsOpen) {
      this.handlers.onCameraLook(0, 0);
      this.prevLtHeld = false;
      this.prevRtHeld = false;

      if (pressB) {
        this.handlers.onOptionsBack();
        return;
      }
      if (pressMenu) {
        this.handlers.onCloseOptions();
        return;
      }
      if (pressLb) this.handlers.onOptionsTab(-1);
      if (pressRb) this.handlers.onOptionsTab(1);
      if (fireUp) this.handlers.onOptionsMove(-1);
      if (fireDown) this.handlers.onOptionsMove(1);
      if (fireLeft) this.handlers.onOptionsAdjust(-1);
      if (fireRight) this.handlers.onOptionsAdjust(1);
      if (pressA) this.handlers.onOptionsConfirm();
      if (pressX) this.handlers.onOptionsResetTab();
      return;
    }

    // Player mode
    if (pressMenu) {
      this.handlers.onOpenOptions();
      this.handlers.onCameraLook(0, 0);
      return;
    }
    if (pressA) this.handlers.onTogglePlay();
    if (pressB) this.handlers.onToggleHud();
    if (pressX) this.handlers.onCycleLoop();
    if (pressY) this.handlers.onToggleShuffle();
    if (pressLb) this.handlers.onCycleCameraMode(-1);
    if (pressRb) this.handlers.onCycleCameraMode(1);
    if (fireUp) this.handlers.onTrackStep(-1);
    if (fireDown) this.handlers.onTrackStep(1);
    if (fireLeft) this.handlers.onHorizontalStep?.(-1);
    if (fireRight) this.handlers.onHorizontalStep?.(1);

    // Analog LT (6) / RT (7) smooth seek with variable pressure speed
    const ltVal = this.buttonValue(pad, 6);
    const rtVal = this.buttonValue(pad, 7);
    const ltHeld = ltVal > TRIGGER_THRESHOLD;
    const rtHeld = rtVal > TRIGGER_THRESHOLD;

    if (ltHeld && !rtHeld) {
      const p = Math.min(1, (ltVal - TRIGGER_THRESHOLD) / (1 - TRIGGER_THRESHOLD));
      const rate = 4.0 + 28.0 * p * p;
      if (!this.prevLtHeld) {
        this.handlers.onAnalogSeek(-3.0);
        this.lastSeekTickMs = nowMs;
      } else if (nowMs - this.lastSeekTickMs >= SEEK_REPEAT_MS) {
        const stepSec = (rate * Math.max(dt, SEEK_REPEAT_MS / 1000));
        this.handlers.onAnalogSeek(-stepSec);
        this.lastSeekTickMs = nowMs;
      }
    } else if (rtHeld && !ltHeld) {
      const p = Math.min(1, (rtVal - TRIGGER_THRESHOLD) / (1 - TRIGGER_THRESHOLD));
      const rate = 4.0 + 28.0 * p * p;
      if (!this.prevRtHeld) {
        this.handlers.onAnalogSeek(3.0);
        this.lastSeekTickMs = nowMs;
      } else if (nowMs - this.lastSeekTickMs >= SEEK_REPEAT_MS) {
        const stepSec = (rate * Math.max(dt, SEEK_REPEAT_MS / 1000));
        this.handlers.onAnalogSeek(stepSec);
        this.lastSeekTickMs = nowMs;
      }
    }
    this.prevLtHeld = ltHeld;
    this.prevRtHeld = rtHeld;

    // Right stick gentle spring-damped camera offset
    this.handlers.onCameraLook(rescaleStick(rxRaw), rescaleStick(ryRaw));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortController.abort();
    this.prevButtons.clear();
  }
}
