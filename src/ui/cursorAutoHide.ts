const CURSOR_HIDDEN_CLASS = 'vox-cursor-hidden';
const IDLE_HIDE_DELAY_MS = 2500;
const MOVE_THRESHOLD_PX = 4;

/**
 * Pure-CSS idle cursor auto-hide controller (zero native OS cursor hiding risk).
 * Uses `html.vox-cursor-hidden` class so all descendant pointer/grab rules are overridden cleanly.
 */
export class CursorAutoHideController {
  private readonly abortController = new AbortController();
  private timerId: number | null = null;
  private lastX: number | null = null;
  private lastY: number | null = null;
  private pointerPressed = false;
  private optionsOpen = false;
  private windowFocused = typeof document !== 'undefined' ? document.hasFocus() : true;
  private disposed = false;

  constructor() {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    const { signal } = this.abortController;

    window.addEventListener('pointermove', this.handlePointerMove, {
      passive: true,
      signal,
    });
    window.addEventListener('pointerdown', this.handlePointerDown, {
      passive: true,
      signal,
    });
    window.addEventListener('pointerup', this.handlePointerUp, {
      passive: true,
      signal,
    });
    window.addEventListener('pointercancel', this.handlePointerCancel, {
      passive: true,
      signal,
    });
    window.addEventListener('wheel', this.handleWheel, {
      passive: true,
      signal,
    });
    window.addEventListener('blur', this.handleWindowBlur, { signal });
    window.addEventListener('focus', this.handleWindowFocus, { signal });
    document.addEventListener('mouseleave', this.handleMouseLeave, { signal });
    document.addEventListener('visibilitychange', this.handleVisibilityChange, {
      signal,
    });

    this.scheduleHide();
  }

  private showCursor(): void {
    document.documentElement.classList.remove(CURSOR_HIDDEN_CLASS);
  }

  private hideCursor(): void {
    document.documentElement.classList.add(CURSOR_HIDDEN_CLASS);
  }

  private clearTimer(): void {
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private canHideNow(): boolean {
    return (
      !this.disposed &&
      !this.optionsOpen &&
      !this.pointerPressed &&
      this.windowFocused &&
      !document.hidden
    );
  }

  private scheduleHide(): void {
    this.clearTimer();
    if (!this.canHideNow()) {
      return;
    }
    this.timerId = window.setTimeout(() => {
      this.timerId = null;
      if (this.canHideNow()) {
        this.hideCursor();
      }
    }, IDLE_HIDE_DELAY_MS);
  }

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.disposed) return;
    this.pointerPressed = event.buttons !== 0;

    if (
      this.lastX !== null &&
      this.lastY !== null &&
      Math.hypot(event.clientX - this.lastX, event.clientY - this.lastY) < MOVE_THRESHOLD_PX
    ) {
      return;
    }

    this.lastX = event.clientX;
    this.lastY = event.clientY;
    this.showCursor();
    if (this.pointerPressed) {
      this.clearTimer();
    } else {
      this.scheduleHide();
    }
  };

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (this.disposed) return;
    this.pointerPressed = true;
    this.lastX = event.clientX;
    this.lastY = event.clientY;
    this.clearTimer();
    this.showCursor();
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (this.disposed) return;
    this.pointerPressed = event.buttons !== 0;
    if (!this.pointerPressed) {
      this.scheduleHide();
    }
  };

  private readonly handlePointerCancel = (): void => {
    if (this.disposed) return;
    this.pointerPressed = false;
    this.scheduleHide();
  };

  private readonly handleWheel = (): void => {
    if (this.disposed) return;
    this.showCursor();
    if (!this.pointerPressed) {
      this.scheduleHide();
    }
  };

  private readonly handleWindowBlur = (): void => {
    if (this.disposed) return;
    this.windowFocused = false;
    this.pointerPressed = false;
    this.clearTimer();
    this.showCursor();
  };

  private readonly handleWindowFocus = (): void => {
    if (this.disposed) return;
    this.windowFocused = true;
    this.scheduleHide();
  };

  private readonly handleMouseLeave = (): void => {
    if (this.disposed) return;
    this.clearTimer();
    this.showCursor();
  };

  private readonly handleVisibilityChange = (): void => {
    if (this.disposed) return;
    if (document.hidden) {
      this.pointerPressed = false;
      this.clearTimer();
      this.showCursor();
    } else {
      this.scheduleHide();
    }
  };

  setOptionsOpen(open: boolean): void {
    if (this.disposed) return;
    this.optionsOpen = open;
    if (open) {
      this.clearTimer();
      this.showCursor();
    } else {
      this.scheduleHide();
    }
  }

  setHudHidden(hidden: boolean): void {
    if (this.disposed) return;
    if (hidden && this.canHideNow()) {
      this.clearTimer();
      this.hideCursor();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTimer();
    this.abortController.abort();
    this.showCursor();
  }
}
