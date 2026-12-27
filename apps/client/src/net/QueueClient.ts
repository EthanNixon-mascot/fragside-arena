export type QueueUpdate =
  | { state: 'connecting' }
  | { state: 'queued'; waiting: number; position: number; elapsedSec: number }
  | { state: 'matched'; roomId: string; opponent: string }
  | { state: 'idle'; reason?: string };

/**
 * Lightweight WebSocket client for the live `/ws/queue` 1v1 matchmaker.
 * Keeps an accurate local elapsed timer and auto-cancels if disconnected.
 */
export class QueueClient {
  private ws: WebSocket | null = null;
  private tickTimer = 0;
  private pingTimer = 0;
  private startedAt = 0;
  private waiting = 1;
  private position = 1;
  private matched = false;

  onUpdate: ((u: QueueUpdate) => void) | null = null;

  get active(): boolean {
    return this.ws !== null;
  }

  start(name: string): void {
    this.cancel();
    this.matched = false;
    this.startedAt = performance.now();
    this.waiting = 1;
    this.position = 1;
    this.onUpdate?.({ state: 'connecting' });

    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws/queue?name=${encodeURIComponent(name)}`);
    this.ws = ws;

    ws.onopen = () => {
      this.emitQueued();
      this.tickTimer = window.setInterval(() => this.emitQueued(), 500);
      this.pingTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send('{"type":"ping"}');
      }, 15_000);
    };

    ws.onmessage = (ev) => {
      let msg: { type?: string; waiting?: number; position?: number; roomId?: string; opponent?: string };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.type === 'queued') {
        this.waiting = msg.waiting ?? 1;
        this.position = msg.position ?? 1;
        this.emitQueued();
      } else if (msg.type === 'matched' && msg.roomId) {
        this.matched = true;
        const roomId = msg.roomId;
        const opponent = msg.opponent ?? 'Opponent';
        this.cleanup();
        this.onUpdate?.({ state: 'matched', roomId, opponent });
      }
    };

    ws.onclose = (ev) => {
      const wasActive = this.ws === ws && !this.matched;
      this.cleanup();
      if (wasActive) {
        this.onUpdate?.({ state: 'idle', reason: ev.reason || undefined });
      }
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  cancel(): void {
    const ws = this.ws;
    this.matched = false;
    this.cleanup();
    if (ws) {
      ws.onclose = null;
      ws.close(1000, 'cancelled');
      this.onUpdate?.({ state: 'idle' });
    }
  }

  private emitQueued(): void {
    if (!this.ws) return;
    const elapsedSec = Math.max(0, Math.floor((performance.now() - this.startedAt) / 1000));
    this.onUpdate?.({
      state: 'queued',
      waiting: this.waiting,
      position: this.position,
      elapsedSec,
    });
  }

  private cleanup(): void {
    clearInterval(this.tickTimer);
    clearInterval(this.pingTimer);
    this.tickTimer = 0;
    this.pingTimer = 0;
    this.ws = null;
  }
}
