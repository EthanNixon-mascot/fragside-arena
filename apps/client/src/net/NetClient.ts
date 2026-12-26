import {
  decode,
  encode,
  helloFor,
  INPUT_REDUNDANCY,
  MsgType,
  type SimEvent,
  type SnapshotMsg,
  type UserCmd,
  type WeaponId,
  type WelcomeMsg,
} from '@fragside/shared';

export interface NetStats {
  pingMs: number;
  snapshotsPerSec: number;
  bytesInPerSec: number;
  bytesOutPerSec: number;
}

/**
 * WebSocket transport to the authoritative server. Every Input packet re-sends the last
 * INPUT_REDUNDANCY commands so a single lost/late frame never costs a tick of movement.
 */
export class NetClient {
  private ws: WebSocket | null = null;
  private readonly recent: UserCmd[] = [];
  private pingTimer = 0;
  private statsTimer = 0;
  private snaps = 0;
  private bytesIn = 0;
  private bytesOut = 0;
  welcome: WelcomeMsg | null = null;
  lastServerTick = 0;
  stats: NetStats = { pingMs: 0, snapshotsPerSec: 0, bytesInPerSec: 0, bytesOutPerSec: 0 };

  onWelcome: ((w: WelcomeMsg) => void) | null = null;
  onSnapshot: ((s: SnapshotMsg, recvTime: number) => void) | null = null;
  onEvents: ((events: SimEvent[]) => void) | null = null;
  onClose: ((reason: string) => void) | null = null;

  connect(name: string, room: string): void {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      this.sendRaw(encode(helloFor(name, room)));
      this.pingTimer = window.setInterval(() => this.sendRaw(encode({ type: MsgType.Ping, clientTime: performance.now() })), 1000);
      this.statsTimer = window.setInterval(() => {
        this.stats.snapshotsPerSec = this.snaps;
        this.stats.bytesInPerSec = this.bytesIn;
        this.stats.bytesOutPerSec = this.bytesOut;
        this.snaps = this.bytesIn = this.bytesOut = 0;
      }, 1000);
    };
    ws.onmessage = (ev) => {
      const data = new Uint8Array(ev.data as ArrayBuffer);
      this.bytesIn += data.byteLength;
      let msg;
      try {
        msg = decode(data);
      } catch {
        return;
      }
      switch (msg.type) {
        case MsgType.Welcome:
          this.welcome = msg;
          this.onWelcome?.(msg);
          break;
        case MsgType.Snapshot:
          this.snaps++;
          this.lastServerTick = msg.tick;
          this.onSnapshot?.(msg, performance.now());
          break;
        case MsgType.Events:
          this.onEvents?.(msg.events);
          break;
        case MsgType.Pong: {
          const rtt = performance.now() - msg.clientTime;
          this.stats.pingMs = this.stats.pingMs === 0 ? rtt : this.stats.pingMs * 0.7 + rtt * 0.3;
          break;
        }
        case MsgType.Error:
          console.warn('[net] server error', msg.code, msg.message);
          break;
      }
    };
    ws.onclose = (ev) => {
      this.cleanup();
      this.onClose?.(ev.reason || `connection closed (${ev.code})`);
    };
  }

  sendCmd(cmd: UserCmd): void {
    this.recent.push(cmd);
    if (this.recent.length > INPUT_REDUNDANCY) this.recent.shift();
    if (!this.welcome) return;
    this.sendRaw(encode({ type: MsgType.Input, ackTick: this.lastServerTick, cmds: this.recent }));
  }

  sendWeaponPick(weaponId: WeaponId): void {
    this.sendRaw(encode({ type: MsgType.WeaponPick, weaponId }));
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN && this.welcome !== null;
  }

  disconnect(): void {
    const ws = this.ws;
    this.onClose = null;
    this.cleanup();
    ws?.close(1000, 'left');
  }

  private sendRaw(bytes: Uint8Array): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.bytesOut += bytes.byteLength;
    this.ws.send(bytes);
  }

  private cleanup(): void {
    clearInterval(this.pingTimer);
    clearInterval(this.statsTimer);
    this.ws = null;
    this.welcome = null;
  }
}
