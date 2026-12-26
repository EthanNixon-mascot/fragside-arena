/** Growable little-endian binary writer (reused per connection to avoid allocations). */
export class ByteWriter {
  private buf: ArrayBuffer;
  private view: DataView;
  private u8: Uint8Array;
  offset = 0;

  constructor(initial = 1024) {
    this.buf = new ArrayBuffer(initial);
    this.view = new DataView(this.buf);
    this.u8 = new Uint8Array(this.buf);
  }

  reset(): this {
    this.offset = 0;
    return this;
  }

  private ensure(n: number): void {
    if (this.offset + n <= this.buf.byteLength) return;
    let size = this.buf.byteLength * 2;
    while (size < this.offset + n) size *= 2;
    const next = new ArrayBuffer(size);
    new Uint8Array(next).set(this.u8.subarray(0, this.offset));
    this.buf = next;
    this.view = new DataView(next);
    this.u8 = new Uint8Array(next);
  }

  u8w(v: number): this { this.ensure(1); this.view.setUint8(this.offset, v); this.offset += 1; return this; }
  u16(v: number): this { this.ensure(2); this.view.setUint16(this.offset, v, true); this.offset += 2; return this; }
  i16(v: number): this { this.ensure(2); this.view.setInt16(this.offset, v, true); this.offset += 2; return this; }
  u32(v: number): this { this.ensure(4); this.view.setUint32(this.offset, v >>> 0, true); this.offset += 4; return this; }
  f32(v: number): this { this.ensure(4); this.view.setFloat32(this.offset, v, true); this.offset += 4; return this; }
  f64(v: number): this { this.ensure(8); this.view.setFloat64(this.offset, v, true); this.offset += 8; return this; }

  /** Angle in radians quantized to 16 bits over [-π, π). */
  angle16(rad: number): this {
    let a = rad % (Math.PI * 2);
    if (a >= Math.PI) a -= Math.PI * 2;
    if (a < -Math.PI) a += Math.PI * 2;
    return this.i16(Math.round((a / Math.PI) * 32767));
  }

  str(s: string): this {
    const bytes = new TextEncoder().encode(s);
    if (bytes.length > 0xffff) throw new Error('string too long');
    this.u16(bytes.length);
    this.ensure(bytes.length);
    this.u8.set(bytes, this.offset);
    this.offset += bytes.length;
    return this;
  }

  /** Copy of the written bytes (safe to transfer / send). */
  finish(): Uint8Array {
    return this.u8.slice(0, this.offset);
  }
}

export class ByteReader {
  private readonly view: DataView;
  offset = 0;

  constructor(private readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  get remaining(): number {
    return this.data.byteLength - this.offset;
  }

  private need(n: number): void {
    if (this.offset + n > this.data.byteLength) throw new RangeError('read past end of packet');
  }

  u8r(): number { this.need(1); const v = this.view.getUint8(this.offset); this.offset += 1; return v; }
  u16(): number { this.need(2); const v = this.view.getUint16(this.offset, true); this.offset += 2; return v; }
  i16(): number { this.need(2); const v = this.view.getInt16(this.offset, true); this.offset += 2; return v; }
  u32(): number { this.need(4); const v = this.view.getUint32(this.offset, true); this.offset += 4; return v; }
  f32(): number { this.need(4); const v = this.view.getFloat32(this.offset, true); this.offset += 4; return v; }
  f64(): number { this.need(8); const v = this.view.getFloat64(this.offset, true); this.offset += 8; return v; }
  angle16(): number { return (this.i16() / 32767) * Math.PI; }

  str(): string {
    const len = this.u16();
    this.need(len);
    const s = new TextDecoder().decode(this.data.subarray(this.offset, this.offset + len));
    this.offset += len;
    return s;
  }
}
