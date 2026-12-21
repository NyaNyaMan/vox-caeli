import {
  closeDesktopWindow,
  getWindowChromeState,
  minimizeDesktopWindow,
  setAlwaysOnTopDesktopWindow,
  subscribeWindowChromeState,
  toggleMaximizeDesktopWindow,
} from '../desktop/tauriBridge';
import type { UiSoundEngine } from './UiSoundEngine';

export interface WindowTitleBarCallbacks {
  onToggleFullscreen: () => void;
}

const HOT_ZONE_Y_PX = 56;
const AUTO_HIDE_DELAY_MS = 1200;

const SVG_PIN = `
<svg class="sw-win-icon" viewBox="0 0 16 16" aria-hidden="true">
  <path d="M5.5 2.5h5M6.5 2.5L6 7l-2.5 2.5h9L10 7l-.5-4.5M8 9.5V14" />
</svg>`;

const SVG_FULLSCREEN_ENTER = `
<svg class="sw-win-icon" viewBox="0 0 16 16" aria-hidden="true">
  <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
</svg>`;

const SVG_FULLSCREEN_EXIT = `
<svg class="sw-win-icon" viewBox="0 0 16 16" aria-hidden="true">
  <path d="M6 2.5V6H2.5M10 2.5V6h3.5M13.5 10H10v3.5M2.5 10H6v3.5" />
</svg>`;

const SVG_MINIMIZE = `
<svg class="sw-win-icon" viewBox="0 0 16 16" aria-hidden="true">
  <path d="M3 8.5h10" />
</svg>`;

const SVG_MAXIMIZE = `
<svg class="sw-win-icon" viewBox="0 0 16 16" aria-hidden="true">
  <rect x="3" y="3" width="10" height="10" />
</svg>`;

const SVG_RESTORE = `
<svg class="sw-win-icon" viewBox="0 0 16 16" aria-hidden="true">
  <rect x="2.5" y="5" width="8.5" height="8.5" />
  <path d="M5 5V2.5h8.5V11H11" />
</svg>`;

const SVG_CLOSE = `
<svg class="sw-win-icon" viewBox="0 0 16 16" aria-hidden="true">
  <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
</svg>`;

/**
 * AC7/8 minimalist auto-hiding floating window title bar for Tauri v2 desktop.
 * Renders a 34px transparent top drag region, crisp 1px inline SVG window controls,
 * and a 1px windowed hairline border that hides when maximized or fullscreen.
 */
export class WindowTitleBar {
  private readonly parent: HTMLElement;
  private readonly uiSound: UiSoundEngine;
  private readonly callbacks: WindowTitleBarCallbacks;

  private readonly frameEl: HTMLDivElement;
  private readonly barEl: HTMLElement;
  private readonly dragEl: HTMLDivElement;
  private readonly controlsEl: HTMLDivElement;

  private readonly pinBtn: HTMLButtonElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly minimizeBtn: HTMLButtonElement;
  private readonly maximizeBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;

  private hideTimer: number | null = null;
  private hoveringControls = false;
  private inHotZone = false;
  private maximized = false;
  private fullscreen = false;
  private pinned = false;
  private disposed = false;

  private unlistenChrome: (() => void) | null = null;

  constructor(
    parent: HTMLElement,
    uiSound: UiSoundEngine,
    callbacks: WindowTitleBarCallbacks
  ) {
    this.parent = parent;
    this.uiSound = uiSound;
    this.callbacks = callbacks;

    this.frameEl = document.createElement('div');
    this.frameEl.className = 'sw-window-frame';
    this.frameEl.setAttribute('aria-hidden', 'true');

    this.barEl = document.createElement('header');
    this.barEl.className = 'sw-titlebar';
    this.barEl.setAttribute('aria-label', 'Window Controls');

    this.dragEl = document.createElement('div');
    this.dragEl.className = 'sw-titlebar-drag';
    this.dragEl.setAttribute('data-tauri-drag-region', '');

    this.controlsEl = document.createElement('div');
    this.controlsEl.className = 'sw-titlebar-controls';

    this.pinBtn = this.createButton('窗口置顶', `${SVG_PIN}<span class="sw-win-pin-led"></span>`);
    this.fullscreenBtn = this.createButton('切换全屏', SVG_FULLSCREEN_ENTER);
    this.minimizeBtn = this.createButton('最小化', SVG_MINIMIZE);
    this.maximizeBtn = this.createButton('最大化', SVG_MAXIMIZE);
    this.closeBtn = this.createButton('关闭', SVG_CLOSE, 'is-close');

    this.controlsEl.append(
      this.pinBtn,
      this.fullscreenBtn,
      this.minimizeBtn,
      this.maximizeBtn,
      this.closeBtn
    );

    this.barEl.append(this.dragEl, this.controlsEl);
    this.parent.append(this.frameEl, this.barEl);

    this.bindEvents();
    this.syncDomState();

    void getWindowChromeState().then((state) => {
      if (this.disposed) return;
      this.pinned = state.alwaysOnTop;
      this.maximized = state.maximized;
      this.fullscreen = state.fullscreen;
      this.syncDomState();
    });

    void subscribeWindowChromeState((state) => {
      if (this.disposed) return;
      this.maximized = state.maximized;
      this.fullscreen = state.fullscreen;
      this.syncDomState();
    }).then((unlisten) => {
      if (this.disposed) {
        unlisten();
        return;
      }
      this.unlistenChrome = unlisten;
    });
  }

  private createButton(label: string, innerHtml: string, extraClass?: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = extraClass ? `sw-win-btn ${extraClass}` : 'sw-win-btn';
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.innerHTML = innerHtml;
    return btn;
  }

  private readonly handleMouseMove = (event: MouseEvent): void => {
    const nextInHotZone = event.clientY <= HOT_ZONE_Y_PX || this.hoveringControls;
    this.inHotZone = nextInHotZone;
    if (nextInHotZone) {
      this.showControls();
    } else {
      this.scheduleHide();
    }
  };

  private readonly handleMouseLeave = (): void => {
    this.hoveringControls = false;
    this.inHotZone = false;
    this.scheduleHide();
  };

  private readonly handleControlsEnter = (): void => {
    this.hoveringControls = true;
    this.showControls();
  };

  private readonly handleControlsLeave = (): void => {
    this.hoveringControls = false;
    if (!this.inHotZone) {
      this.scheduleHide();
    }
  };

  private readonly handleDragDblClick = (): void => {
    if (this.fullscreen) return;
    // Tauri v2 data-tauri-drag-region natively toggles maximize on double-click;
    // only play the subtle UI audio cue here to avoid double-toggling.
    this.uiSound.playTab();
  };

  private readonly handlePinClick = (): void => {
    const target = !this.pinned;
    void setAlwaysOnTopDesktopWindow(target).then((applied) => {
      if (this.disposed) return;
      this.pinned = applied;
      if (applied) {
        this.uiSound.playConfirm();
      } else {
        this.uiSound.playBack();
      }
      this.syncDomState();
    });
  };

  private readonly handleFullscreenClick = (): void => {
    this.uiSound.playTab();
    this.callbacks.onToggleFullscreen();
  };

  private readonly handleMinimizeClick = (): void => {
    this.uiSound.playBack();
    void minimizeDesktopWindow();
  };

  private readonly handleMaximizeClick = (): void => {
    this.uiSound.playTab();
    if (this.fullscreen) {
      this.callbacks.onToggleFullscreen();
      return;
    }
    void toggleMaximizeDesktopWindow().then((isMax) => {
      if (this.disposed) return;
      this.maximized = isMax;
      this.syncDomState();
    });
  };

  private readonly handleCloseClick = (): void => {
    this.uiSound.playBack();
    void closeDesktopWindow();
  };

  private readonly handleBtnHover = (): void => {
    this.uiSound.playHover();
  };

  private bindEvents(): void {
    window.addEventListener('mousemove', this.handleMouseMove, { passive: true });
    document.addEventListener('mouseleave', this.handleMouseLeave);

    this.controlsEl.addEventListener('mouseenter', this.handleControlsEnter);
    this.controlsEl.addEventListener('mouseleave', this.handleControlsLeave);

    this.dragEl.addEventListener('dblclick', this.handleDragDblClick);

    this.pinBtn.addEventListener('click', this.handlePinClick);
    this.fullscreenBtn.addEventListener('click', this.handleFullscreenClick);
    this.minimizeBtn.addEventListener('click', this.handleMinimizeClick);
    this.maximizeBtn.addEventListener('click', this.handleMaximizeClick);
    this.closeBtn.addEventListener('click', this.handleCloseClick);

    for (const btn of [
      this.pinBtn,
      this.fullscreenBtn,
      this.minimizeBtn,
      this.maximizeBtn,
      this.closeBtn,
    ]) {
      btn.addEventListener('mouseenter', this.handleBtnHover);
    }
  }

  private showControls(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    this.barEl.classList.add('is-visible');
  }

  private scheduleHide(): void {
    if (this.hideTimer !== null) {
      return;
    }
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = null;
      if (!this.hoveringControls && !this.inHotZone) {
        this.barEl.classList.remove('is-visible');
      }
    }, AUTO_HIDE_DELAY_MS);
  }

  private syncDomState(): void {
    this.barEl.classList.toggle('is-fullscreen', this.fullscreen);
    this.barEl.classList.toggle('is-maximized', this.maximized);
    this.frameEl.classList.toggle('is-fullscreen', this.fullscreen);
    this.frameEl.classList.toggle('is-maximized', this.maximized);

    if (this.fullscreen) {
      this.dragEl.removeAttribute('data-tauri-drag-region');
    } else {
      this.dragEl.setAttribute('data-tauri-drag-region', '');
    }

    this.pinBtn.classList.toggle('is-pinned', this.pinned);
    this.pinBtn.setAttribute('aria-pressed', String(this.pinned));
    const pinLabel = this.pinned ? '取消窗口置顶' : '窗口置顶';
    this.pinBtn.title = pinLabel;
    this.pinBtn.setAttribute('aria-label', pinLabel);

    const fsLabel = this.fullscreen ? '退出全屏' : '进入全屏';
    this.fullscreenBtn.innerHTML = this.fullscreen ? SVG_FULLSCREEN_EXIT : SVG_FULLSCREEN_ENTER;
    this.fullscreenBtn.title = fsLabel;
    this.fullscreenBtn.setAttribute('aria-label', fsLabel);

    const showRestore = this.maximized || this.fullscreen;
    const maxLabel = this.fullscreen ? '退出全屏' : this.maximized ? '还原窗口' : '最大化';
    this.maximizeBtn.innerHTML = showRestore ? SVG_RESTORE : SVG_MAXIMIZE;
    this.maximizeBtn.title = maxLabel;
    this.maximizeBtn.setAttribute('aria-label', maxLabel);
  }

  setOptionsOpen(open: boolean): void {
    this.barEl.classList.toggle('is-options-open', open);
  }

  setFullscreenState(fullscreen: boolean): void {
    if (this.fullscreen === fullscreen) return;
    this.fullscreen = fullscreen;
    this.syncDomState();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }

    this.unlistenChrome?.();
    this.unlistenChrome = null;

    window.removeEventListener('mousemove', this.handleMouseMove);
    document.removeEventListener('mouseleave', this.handleMouseLeave);

    this.controlsEl.removeEventListener('mouseenter', this.handleControlsEnter);
    this.controlsEl.removeEventListener('mouseleave', this.handleControlsLeave);

    this.dragEl.removeEventListener('dblclick', this.handleDragDblClick);

    this.pinBtn.removeEventListener('click', this.handlePinClick);
    this.fullscreenBtn.removeEventListener('click', this.handleFullscreenClick);
    this.minimizeBtn.removeEventListener('click', this.handleMinimizeClick);
    this.maximizeBtn.removeEventListener('click', this.handleMaximizeClick);
    this.closeBtn.removeEventListener('click', this.handleCloseClick);

    for (const btn of [
      this.pinBtn,
      this.fullscreenBtn,
      this.minimizeBtn,
      this.maximizeBtn,
      this.closeBtn,
    ]) {
      btn.removeEventListener('mouseenter', this.handleBtnHover);
    }

    this.frameEl.remove();
    this.barEl.remove();
  }
}
