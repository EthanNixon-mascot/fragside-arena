import crypto from 'node:crypto';

export interface QueueClientSink {
  sendJson(payload: QueueServerMsg): void;
  close(code?: number, reason?: string): void;
}

export type QueueServerMsg =
  | { type: 'queued'; waiting: number; position: number }
  | { type: 'matched'; roomId: string; opponent: string }
  | { type: 'pong' };

interface QueueEntry {
  id: number;
  name: string;
  joinedAt: number;
  sink: QueueClientSink;
}

/**
 * Real-time FIFO 1v1 matchmaking queue.
 * As soon as two players are waiting, pairs them into a dedicated 2-player, no-bot-fill
 * 128-tick room (`q1v1-<hex>-nobot`) and notifies both sockets immediately.
 */
export class Queue1v1 {
  private readonly entries: QueueEntry[] = [];
  private matchSeq = 1;

  get size(): number {
    return this.entries.length;
  }

  enqueue(id: number, rawName: string, sink: QueueClientSink): void {
    this.removeById(id);
    const name = sanitizeQueueName(rawName);
    this.entries.push({ id, name, joinedAt: Date.now(), sink });
    this.tryMatch();
    this.broadcastStatus();
  }

  leave(id: number): void {
    if (this.removeById(id)) {
      this.broadcastStatus();
    }
  }

  private removeById(id: number): boolean {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx === -1) return false;
    this.entries.splice(idx, 1);
    return true;
  }

  private tryMatch(): void {
    while (this.entries.length >= 2) {
      const a = this.entries.shift()!;
      const b = this.entries.shift()!;
      const token = crypto.randomBytes(3).toString('hex');
      const seq = (this.matchSeq++).toString(36);
      // `-nobot` suffix ensures Room disables bot-fill for pure human-vs-human 1v1
      const roomId = `q1v1-${seq}${token}-nobot`;
      a.sink.sendJson({ type: 'matched', roomId, opponent: b.name });
      b.sink.sendJson({ type: 'matched', roomId, opponent: a.name });
      a.sink.close(1000, 'matched');
      b.sink.close(1000, 'matched');
    }
  }

  private broadcastStatus(): void {
    const waiting = this.entries.length;
    for (let i = 0; i < waiting; i++) {
      this.entries[i].sink.sendJson({
        type: 'queued',
        waiting,
        position: i + 1,
      });
    }
  }
}

function sanitizeQueueName(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 24);
  return clean || 'Player';
}
