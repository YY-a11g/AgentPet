// ============================================================
// Window Manager — manages desktop overlay windows for each pet
// Creates transparent, click-through windows with per-pet canvases.
// ============================================================

import { BrowserWindow, screen } from 'electron';
import { WindowPosition } from '../core/types';

export type PetWindow = {
  id: string;
  petId: string;
  browserWindow: BrowserWindow;
  position: WindowPosition;
  zIndex: number;
  /** Original window size — never mutated by resize events. */
  intendedWidth: number;
  intendedHeight: number;
};

export type WindowManagerConfig = {
  defaultWidth: number;
  defaultHeight: number;
  transparent: boolean;
  frame: boolean;
  alwaysOnTop: boolean;
  resizable: boolean;
};

export class WindowManager {
  private windows: Map<string, PetWindow> = new Map();
  private bubbleWindows: Map<string, BrowserWindow> = new Map();
  private zCounter: number = 0;
  private config: WindowManagerConfig;
  private preloadPath: string;

  constructor(config?: Partial<WindowManagerConfig>) {
    this.config = {
      defaultWidth: 256,
      defaultHeight: 256,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      resizable: false,
      ...config,
    };
    this.preloadPath = '';
  }

  setPreloadPath(path: string): void {
    this.preloadPath = path;
  }

  // ---- create / destroy ----

  createWindow(petId: string, position?: Partial<WindowPosition>): PetWindow {
    if (this.windows.has(petId)) {
      throw new Error(`Window for pet "${petId}" already exists.`);
    }

    const primaryDisplay = screen.getPrimaryDisplay();
    const { width: screenW, height: screenH } = primaryDisplay.workAreaSize;
    const width = this.config.defaultWidth;
    const height = this.config.defaultHeight;

    const defaultPos: WindowPosition = {
      x: Math.random() * (screenW - width * 2) + width,
      y: Math.random() * (screenH - height * 2) + height,
      width,
      height,
    };

    const pos = { ...defaultPos, ...position };

    const bw = new BrowserWindow({
      width: pos.width,
      height: pos.height,
      x: pos.x,
      y: pos.y,
      transparent: this.config.transparent,
      frame: this.config.frame,
      alwaysOnTop: this.config.alwaysOnTop,
      resizable: this.config.resizable,
      hasShadow: false,
      skipTaskbar: true,
      focusable: true,
      webPreferences: {
        preload: this.preloadPath || undefined,
        nodeIntegration: true,
        contextIsolation: false,
        webSecurity: false,
        offscreen: false,
      },
    });

    // Click-through for non-pet regions
    bw.setIgnoreMouseEvents(false);

    // Top-most window level above all other windows including taskbar overlays
    bw.setAlwaysOnTop(true, 'screen-saver');

    const petWindow: PetWindow = {
      id: `win_${petId}`,
      petId,
      browserWindow: bw,
      position: pos,
      zIndex: ++this.zCounter,
      intendedWidth: pos.width,
      intendedHeight: pos.height,
    };

    // Track position changes
    bw.on('move', () => {
      const [x, y] = bw.getPosition();
      petWindow.position.x = x;
      petWindow.position.y = y;
    });

    bw.on('resize', () => {
      const [w, h] = bw.getSize();
      petWindow.position.width = w;
      petWindow.position.height = h;
    });

    // Click-to-focus
    bw.on('focus', () => {
      petWindow.zIndex = ++this.zCounter;
      this.updateWindowZOrder();
    });

    // Prevent actual close, just hide
    bw.on('close', (e) => {
      e.preventDefault();
      bw.hide();
    });

    this.windows.set(petId, petWindow);
    return petWindow;
  }

  destroyWindow(petId: string): void {
    const petWin = this.windows.get(petId);
    if (!petWin) return;
    petWin.browserWindow.destroy();
    this.windows.delete(petId);
  }

  // ---- visibility ----

  showWindow(petId: string): void {
    const petWin = this.windows.get(petId);
    if (petWin && !petWin.browserWindow.isDestroyed()) {
      petWin.browserWindow.show();
    }
  }

  hideWindow(petId: string): void {
    const petWin = this.windows.get(petId);
    if (petWin && !petWin.browserWindow.isDestroyed()) {
      petWin.browserWindow.hide();
    }
  }

  hideAll(): void {
    for (const [, petWin] of this.windows) {
      if (!petWin.browserWindow.isDestroyed()) {
        petWin.browserWindow.hide();
      }
    }
  }

  showAll(): void {
    for (const [, petWin] of this.windows) {
      if (!petWin.browserWindow.isDestroyed()) {
        petWin.browserWindow.show();
      }
    }
  }

  // ---- positioning ----

  moveWindow(petId: string, x: number, y: number): void {
    const petWin = this.windows.get(petId);
    if (petWin && !petWin.browserWindow.isDestroyed()) {
      petWin.browserWindow.setPosition(x, y);
      petWin.position.x = x;
      petWin.position.y = y;
    }
  }

  resizeWindow(petId: string, width: number, height: number): void {
    const petWin = this.windows.get(petId);
    if (petWin && !petWin.browserWindow.isDestroyed()) {
      // Use setBounds instead of setSize to work around Electron bug #42258:
      // setSize() refuses to shrink when resizable=false on Windows 11.
      const [x, y] = petWin.browserWindow.getPosition();
      petWin.browserWindow.setBounds({ x, y, width, height });
      petWin.position.width = width;
      petWin.position.height = height;
      petWin.intendedWidth = width;
      petWin.intendedHeight = height;
    }
  }

  getPosition(petId: string): WindowPosition | undefined {
    return this.windows.get(petId)?.position;
  }

  getAllPositions(): Map<string, WindowPosition> {
    const positions = new Map<string, WindowPosition>();
    for (const [id, pw] of this.windows) {
      positions.set(id, { ...pw.position });
    }
    return positions;
  }

  // ---- Z-order stacking ----

  private updateWindowZOrder(): void {
    const sorted = Array.from(this.windows.values())
      .sort((a, b) => a.zIndex - b.zIndex);

    // On Windows, we can use setAlwaysOnTop refresh to manage relative z-order
    for (let i = 0; i < sorted.length; i++) {
      const pw = sorted[i];
      if (!pw.browserWindow.isDestroyed() && pw.browserWindow.isVisible()) {
        // Toggle alwaysOnTop to bring to front of screen-saver layer
        pw.browserWindow.setAlwaysOnTop(true, 'screen-saver');
      }
    }
  }

  /** Bring a specific pet window to the top */
  bringToFront(petId: string): void {
    const petWin = this.windows.get(petId);
    if (!petWin || petWin.browserWindow.isDestroyed()) return;

    petWin.zIndex = ++this.zCounter;

    // Force to top
    petWin.browserWindow.setAlwaysOnTop(true, 'screen-saver');
    petWin.browserWindow.show();
    petWin.browserWindow.focus();

    this.updateWindowZOrder();
  }

  // ---- click-through control ----

  /** Allow clicks to pass through the window entirely */
  setClickThrough(petId: string, clickThrough: boolean): void {
    const petWin = this.windows.get(petId);
    if (petWin && !petWin.browserWindow.isDestroyed()) {
      petWin.browserWindow.setIgnoreMouseEvents(clickThrough, { forward: true });
    }
  }

  /** Set click-through for a specific region (pet area is clickable, rest is transparent) */
  setRegionClickMask(petId: string, maskRect: { x: number; y: number; width: number; height: number }): void {
    const petWin = this.windows.get(petId);
    if (!petWin || petWin.browserWindow.isDestroyed()) return;

    // Windows: set a region where clicks pass through
    // This is done via the renderer process by sending IPC
    petWin.browserWindow.webContents.send('set-click-mask', maskRect);
  }

  // ---- inter-window operations ----

  /** Check if two pet windows overlap/collide */
  checkOverlap(petA: string, petB: string): boolean {
    const posA = this.windows.get(petA)?.position;
    const posB = this.windows.get(petB)?.position;
    if (!posA || !posB) return false;

    return !(
      posA.x + posA.width < posB.x ||
      posB.x + posB.width < posA.x ||
      posA.y + posA.height < posB.y ||
      posB.y + posB.height < posA.y
    );
  }

  /** Get distance between two pet window centers */
  getDistance(petA: string, petB: string): number {
    const posA = this.windows.get(petA)?.position;
    const posB = this.windows.get(petB)?.position;
    if (!posA || !posB) return Infinity;

    const cxA = posA.x + posA.width / 2;
    const cyA = posA.y + posA.height / 2;
    const cxB = posB.x + posB.width / 2;
    const cyB = posB.y + posB.height / 2;
    return Math.sqrt((cxB - cxA) ** 2 + (cyB - cyA) ** 2);
  }

  // ---- query ----

  getWindow(petId: string): PetWindow | undefined {
    return this.windows.get(petId);
  }

  getAllWindows(): PetWindow[] {
    return Array.from(this.windows.values());
  }

  get windowCount(): number {
    return this.windows.size;
  }

  // ---- speech bubble window ----

  showSpeechBubble(petId: string, text: string, duration: number = 5000): void {
    const petWin = this.windows.get(petId);
    if (!petWin || petWin.browserWindow.isDestroyed()) return;

    // Destroy any existing bubble window — the old one closes itself
    // via window.close() after its timeout, but we clean up explicitly.
    const existing = this.bubbleWindows.get(petId);
    if (existing && !existing.isDestroyed()) {
      existing.destroy();
    }

    const bubbleWin = new BrowserWindow({
      width: 300,
      height: 80,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
      },
    });
    bubbleWin.loadFile('dist/renderer/speech-bubble.html');
    this.bubbleWindows.set(petId, bubbleWin);

    bubbleWin.on('closed', () => {
      this.bubbleWindows.delete(petId);
    });

    // Position bubble relative to pet window
    const petBounds = petWin.browserWindow.getBounds();
    const display = screen.getDisplayMatching(petBounds);
    const screenCenterX = display.bounds.x + display.bounds.width / 2;
    const petCenterX = petBounds.x + petBounds.width / 2;
    const isOnLeft = petCenterX < screenCenterX;

    const bubbleW = 300;
    const bubbleH = 80;
    const gap = 8;

    let bubbleX: number;
    const bubbleY = petBounds.y + petBounds.height / 2 - bubbleH / 2;

    if (isOnLeft) {
      // Pet on left → bubble on right, arrow points left
      bubbleX = petBounds.x + petBounds.width + gap;
    } else {
      // Pet on right → bubble on left, arrow points right
      bubbleX = petBounds.x - bubbleW - gap;
    }

    bubbleWin.setPosition(Math.round(bubbleX), Math.round(bubbleY));
    bubbleWin.webContents.send('bubble:show', {
      text,
      arrow: isOnLeft ? 'left' : 'right',
      duration,
    });
    bubbleWin.showInactive();
  }

  hideSpeechBubble(petId: string): void {
    const bubbleWin = this.bubbleWindows.get(petId);
    if (bubbleWin && !bubbleWin.isDestroyed()) {
      bubbleWin.hide();
      bubbleWin.webContents.send('bubble:show', { text: '', arrow: '', duration: 0 });
    }
  }

  // ---- cleanup ----

  destroyAll(): void {
    for (const [, petWin] of this.windows) {
      if (!petWin.browserWindow.isDestroyed()) {
        petWin.browserWindow.destroy();
      }
    }
    this.windows.clear();
    for (const [, bubbleWin] of this.bubbleWindows) {
      if (!bubbleWin.isDestroyed()) bubbleWin.destroy();
    }
    this.bubbleWindows.clear();
  }
}
