import { describe, expect, it } from 'vitest';
import { Queue1v1, type QueueServerMsg } from '../src/matchmaking/Queue1v1';

function mockSink() {
  const sent: QueueServerMsg[] = [];
  let closed = false;
  return {
    sent,
    get closed() {
      return closed;
    },
    sink: {
      sendJson(m: QueueServerMsg) {
        sent.push(m);
      },
      close() {
        closed = true;
      },
    },
  };
}

describe('Queue1v1', () => {
  it('queues a solo player, pairs immediately when a second player joins, and assigns a -nobot 1v1 room', () => {
    const q = new Queue1v1();
    const a = mockSink();
    const b = mockSink();

    q.enqueue(1, 'Alice', a.sink);
    expect(q.size).toBe(1);
    expect(a.sent.at(-1)).toEqual({ type: 'queued', waiting: 1, position: 1 });

    q.enqueue(2, 'Bob', b.sink);
    expect(q.size).toBe(0);
    const ma = a.sent.find((m) => m.type === 'matched');
    const mb = b.sent.find((m) => m.type === 'matched');
    expect(ma?.type === 'matched' && ma.opponent).toBe('Bob');
    expect(mb?.type === 'matched' && mb.opponent).toBe('Alice');
    expect(ma?.type === 'matched' && mb?.type === 'matched' && ma.roomId === mb.roomId).toBe(true);
    expect(ma?.type === 'matched' && ma.roomId.endsWith('-nobot')).toBe(true);
    expect(a.closed).toBe(true);
    expect(b.closed).toBe(true);
  });

  it('removes cancelled players cleanly without stale pairing', () => {
    const q = new Queue1v1();
    const a = mockSink();
    const b = mockSink();

    q.enqueue(1, 'Alice', a.sink);
    q.leave(1);
    expect(q.size).toBe(0);

    q.enqueue(2, 'Bob', b.sink);
    expect(q.size).toBe(1);
    expect(b.sent.at(-1)).toEqual({ type: 'queued', waiting: 1, position: 1 });
    expect(b.closed).toBe(false);
  });
});
