// ============================================================
// BubbleManager — manages status & speech bubbles in pet window
// ============================================================

const DEFAULT_STATUS_DURATION = 3000;
const MIN_SPEECH_DURATION = 4000;
const MAX_SPEECH_DURATION = 12000;
const MS_PER_CHAR = 80;

export class BubbleManager {
  private statusEl: HTMLElement;
  private speechEl: HTMLElement;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private speechTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.statusEl = document.getElementById('bubble')!;
    this.speechEl = document.getElementById('chat-bubble')!;
  }

  // ---- Status bubble (overhead, centered above pet) ----

  showStatus(text: string, duration: number = DEFAULT_STATUS_DURATION): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.add('visible');
    if (this.statusTimer) clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => this.hideStatus(), duration);
  }

  hideStatus(): void {
    this.statusEl.classList.remove('visible');
    this.statusTimer = null;
  }

  // ---- Speech bubble (side-positioned, for chat responses) ----
  // Always on the right side of the window, arrow points left ← toward model.

  showSpeech(text: string): void {
    if (!text) return;

    this.speechEl.className = 'arrow-left';
    this.speechEl.textContent = text;
    this.speechEl.classList.add('visible');

    const duration = Math.max(MIN_SPEECH_DURATION, Math.min(MAX_SPEECH_DURATION, text.length * MS_PER_CHAR));
    if (this.speechTimer) clearTimeout(this.speechTimer);
    this.speechTimer = setTimeout(() => this.hideSpeech(), duration);
  }

  hideSpeech(): void {
    this.speechEl.classList.remove('visible');
    this.speechTimer = null;
  }

  // ---- Cleanup ----

  dispose(): void {
    if (this.statusTimer) clearTimeout(this.statusTimer);
    if (this.speechTimer) clearTimeout(this.speechTimer);
  }
}
