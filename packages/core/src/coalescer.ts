export interface CoalescedDelta {
  readonly kind: "text" | "thinking";
  readonly turnId?: string;
  readonly text: string;
}

/**
 * Coalesces rapid streaming text/thinking deltas on a short timer so UI consumers do not
 * re-render hundreds of times per second, while allowing immediate flushes before tool/turn boundaries.
 */
export class TextDeltaCoalescer {
  private readonly flushIntervalMs: number;
  private readonly onFlush: (delta: CoalescedDelta) => void;
  private buffer: CoalescedDelta | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(flushIntervalMs: number, onFlush: (delta: CoalescedDelta) => void) {
    this.flushIntervalMs = Math.max(0, flushIntervalMs);
    this.onFlush = onFlush;
  }

  push(kind: "text" | "thinking", text: string, turnId?: string): void {
    if (!text) return;
    if (this.flushIntervalMs === 0) {
      this.onFlush({ kind, ...(turnId ? { turnId } : {}), text });
      return;
    }

    if (this.buffer && (this.buffer.kind !== kind || this.buffer.turnId !== turnId)) {
      this.flush();
    }

    this.buffer = this.buffer
      ? { ...this.buffer, text: `${this.buffer.text}${text}` }
      : { kind, ...(turnId ? { turnId } : {}), text };

    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.flush();
      }, this.flushIntervalMs);
    }
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (!this.buffer) return;
    const next = this.buffer;
    this.buffer = null;
    this.onFlush(next);
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.buffer = null;
  }
}
