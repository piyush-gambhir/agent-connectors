export class EventHub<T> {
  private readonly listeners = new Set<(event: T) => void>();
  private closed = false;

  subscribe(listener: (event: T) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: T): void {
    if (this.closed) return;
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}
