// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { BranchHint } from "./branch-hint-section.js";

/**
 * (#4415) One shared encoder for names. `new TextEncoder()` per `name()` call
 * allocated one object per import, export, function name and custom-section
 * key in the module.
 */
const NAME_ENCODER = new TextEncoder();
const INITIAL_CAPACITY = 1024;

export class WasmEncoder {
  /** What the compiler knows of the branches in the code written so far. */
  readonly branchHints: BranchHint[] = [];
  /** Complete sections can stay in their own buffers until the final copy. */
  private chunks?: Uint8Array[];
  private chunkBytes = 0;
  private buf: Uint8Array = new Uint8Array(INITIAL_CAPACITY);
  private len = 0;
  private sections = 0;

  private ensure(extra: number): void {
    const need = this.len + extra;
    if (need <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < need) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  byte(b: number): void {
    if (this.len === this.buf.length) this.ensure(1);
    this.buf[this.len++] = b & 0xff;
  }

  bytes(bs: number[] | Uint8Array): void {
    this.ensure(bs.length);
    if (bs instanceof Uint8Array) {
      this.buf.set(bs, this.len);
      this.len += bs.length;
      return;
    }
    for (const b of bs) this.buf[this.len++] = b & 0xff;
  }

  /** Writes the bytes between two places, and the hints that belong to them, once more. */
  repeat({ from, to, firstHint, endHint }: { from: number; to: number; firstHint: number; endHint: number }): void {
    // A repeat may span sections. Instruction writers normally have a single buffer.
    if (this.chunks) {
      this.buf = this.finish();
      this.len = this.buf.length;
      this.chunks = undefined;
      this.chunkBytes = 0;
    }
    const moved = this.len - from;
    this.ensure(to - from);
    this.buf.copyWithin(this.len, from, to);
    this.len += to - from;
    for (const { offset, usually } of this.branchHints.slice(firstHint, endHint))
      this.branchHints.push({ offset: offset + moved, usually });
  }

  /** Unsigned LEB128 */
  u32(value: number): void {
    // #1858 P0.6: this encoder is the last line of defense before bytes hit the
    // wasm binary. Previously a value >= 2^32 silently truncated and a negative
    // value (e.g. -1 from a stale/underflowed index) encoded as 0xFFFFFFFF —
    // plausible-but-wrong bytes that produce an invalid module caught (if at
    // all) only at instantiation. Fail loud on out-of-range input instead.
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
      throw new RangeError(`u32 out of range: ${value}`);
    }
    do {
      let b = value & 0x7f;
      value >>>= 7;
      if (value !== 0) b |= 0x80;
      this.byte(b);
    } while (value !== 0);
  }

  /** Unsigned LEB128 padded to the fixed 5 bytes a relocation patches in place. */
  u32Padded(value: number): void {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
      throw new RangeError(`u32 out of range: ${value}`);
    }
    for (let i = 0; i < 4; i++) this.byte(((value >>> (7 * i)) & 0x7f) | 0x80);
    this.byte(value >>> 28);
  }

  /** Signed LEB128 */
  i32(value: number): void {
    let more = true;
    while (more) {
      let b = value & 0x7f;
      value >>= 7;
      if ((value === 0 && (b & 0x40) === 0) || (value === -1 && (b & 0x40) !== 0)) {
        more = false;
      } else {
        b |= 0x80;
      }
      this.byte(b);
    }
  }

  /** Signed LEB128 i64 — truncate to 64 bits to prevent overflow */
  i64(value: bigint): void {
    value = BigInt.asIntN(64, value);
    let more = true;
    while (more) {
      let b = Number(value & 0x7fn);
      value >>= 7n;
      if ((value === 0n && (b & 0x40) === 0) || (value === -1n && (b & 0x40) !== 0)) {
        more = false;
      } else {
        b |= 0x80;
      }
      this.byte(b);
    }
  }

  /** IEEE 754 f64 little-endian */
  f64(value: number): void {
    const buf = new ArrayBuffer(8);
    new Float64Array(buf)[0] = value;
    this.bytes(new Uint8Array(buf));
  }

  /** IEEE 754 f32 little-endian */
  f32(value: number): void {
    const buf = new ArrayBuffer(4);
    new Float32Array(buf)[0] = value;
    this.bytes(new Uint8Array(buf));
  }

  /** v128 constant — 16 bytes little-endian */
  v128(bytes: Uint8Array): void {
    if (bytes.length !== 16) throw new Error("v128 must be exactly 16 bytes");
    this.bytes(bytes);
  }

  /** UTF-8 string with length prefix */
  name(s: string): void {
    this.sized(NAME_ENCODER.encode(s));
  }

  /** The written prefix never changes. Keep this view inside the encoder. */
  private view(): Uint8Array {
    return this.buf.subarray(0, this.len);
  }

  /** The offset after the length prefix is the base for positions and relocations. */
  sized(body: WasmEncoder | Uint8Array, section?: number): number {
    if (body === this) throw new Error("Cannot encode a buffer inside itself");
    if (section !== undefined) {
      this.sections++;
      this.byte(section);
    }
    this.u32(body.length);
    const start = this.length;
    if (!(body instanceof WasmEncoder)) this.bytes(body);
    else if (body.chunks || (section !== undefined && body.len > this.buf.length - this.len)) {
      // A section that would grow the module can keep its own storage. Ordinary function
      // bodies still pack together so thousands of small backing buffers can be collected.
      const chunks = (this.chunks ??= []);
      chunks.push(this.view());
      if (body.chunks) for (const chunk of body.chunks) chunks.push(chunk);
      chunks.push(body.view());
      this.chunkBytes = start + body.length;
      this.buf = new Uint8Array(INITIAL_CAPACITY);
      this.len = 0;
    } else this.bytes(body.view());
    return start;
  }

  /** Section id, length and payload. */
  section(id: number, content: (enc: WasmEncoder) => void): void {
    const sub = new WasmEncoder();
    content(sub);
    this.sized(sub, id);
  }

  /** Vector: u32 count + items */
  vector<T>(items: T[], encode: (item: T, enc: WasmEncoder) => void): void {
    this.u32(items.length);
    for (const item of items) encode(item, this);
  }

  /** Sections written so far. */
  get sectionCount(): number {
    return this.sections;
  }

  /** Get current buffer length */
  get length(): number {
    return this.chunkBytes + this.len;
  }

  /** Get current write position (alias for length, used by relocation tracking) */
  get position(): number {
    return this.length;
  }

  /** Each call returns an independent snapshot, even after the encoder accepts more writes. */
  finish(): Uint8Array {
    if (!this.chunks) return this.buf.slice(0, this.len);
    const result = new Uint8Array(this.length);
    let at = 0;
    for (const chunk of this.chunks) {
      result.set(chunk, at);
      at += chunk.length;
    }
    result.set(this.view(), at);
    return result;
  }
}
