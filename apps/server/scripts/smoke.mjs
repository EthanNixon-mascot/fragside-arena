// Smoke test against a running server: node apps/server/scripts/smoke.mjs ws://127.0.0.1:8080/ws
import WebSocket from 'ws';

const url = process.argv[2] ?? 'ws://127.0.0.1:8080/ws';
const PROTOCOL = 2;

function hello(name, room) {
  const enc = new TextEncoder();
  const n = enc.encode(name), r = enc.encode(room);
  const buf = new Uint8Array(1 + 2 + 2 + n.length + 2 + r.length);
  const dv = new DataView(buf.buffer);
  let o = 0;
  buf[o++] = 1; dv.setUint16(o, PROTOCOL, true); o += 2;
  dv.setUint16(o, n.length, true); o += 2; buf.set(n, o); o += n.length;
  dv.setUint16(o, r.length, true); o += 2; buf.set(r, o);
  return buf;
}

const ws = new WebSocket(url);
ws.binaryType = 'arraybuffer';
let welcome = false, snaps = 0, firstSnapAt = 0;
ws.on('open', () => ws.send(hello('smoke', 'smoke-test')));
ws.on('message', (data) => {
  const type = new Uint8Array(data)[0];
  if (type === 64) welcome = true;
  if (type === 65) { if (!snaps) firstSnapAt = Date.now(); snaps++; }
  if (type === 67) { console.error('server error packet'); process.exit(1); }
});
ws.on('close', (code, reason) => console.log('closed', code, String(reason)));
setTimeout(() => {
  const secs = (Date.now() - firstSnapAt) / 1000;
  const rate = snaps / secs;
  console.log(JSON.stringify({ welcome, snaps, rate: Math.round(rate) }));
  ws.close();
  process.exit(welcome && rate > 110 && rate < 140 ? 0 : 1);
}, 3000);
