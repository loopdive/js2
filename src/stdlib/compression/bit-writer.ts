// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Bits on their way out, the lowest first, and the bytes they make until someone takes them. */
export class BitWriter {
  #bytes = new Uint8Array(1024);
  #start = 0;
  #end = 0;
  #held = 0;
  #count = 0;

  /** How many bytes wait. */
  get size(): number {
    return this.#end - this.#start;
  }

  #makeRoom(size: number): void {
    if (this.#end + size <= this.#bytes.length) return;
    const waiting = this.#bytes.subarray(this.#start, this.#end);
    const bytes = new Uint8Array(Math.max(2 * (waiting.length + size), 1024));
    bytes.set(waiting);
    this.#end -= this.#start;
    this.#start = 0;
    this.#bytes = bytes;
  }

  /** The lowest `count` bits of `value`, at most 16. */
  bits(value: number, count: number): void {
    this.#held |= value << this.#count;
    this.#count += count;
    if (this.#count < 16) return;
    this.#makeRoom(2);
    this.#bytes[this.#end++] = this.#held;
    this.#bytes[this.#end++] = this.#held >>> 8;
    this.#held >>>= 16;
    this.#count -= 16;
  }

  /** The bits that fill whole bytes; fewer than eight stay. */
  flush(): void {
    this.#makeRoom(2);
    for (; this.#count >= 8; this.#count -= 8) {
      this.#bytes[this.#end++] = this.#held;
      this.#held >>>= 8;
    }
  }

  /** Zeros up to the end of a byte. */
  align(): void {
    if (this.#count % 8 > 0) this.bits(0, 8 - (this.#count % 8));
    this.flush();
  }

  /** Whole bytes, behind {@link align}. */
  bytes(bytes: Uint8Array): void {
    this.#makeRoom(bytes.length);
    this.#bytes.set(bytes, this.#end);
    this.#end += bytes.length;
  }

  /** Moves as many bytes as fit to `target`, and says how many. */
  take(target: Uint8Array): number {
    const count = Math.min(target.length, this.size);
    target.set(this.#bytes.subarray(this.#start, this.#start + count));
    this.#start += count;
    if (this.#start === this.#end) this.#start = this.#end = 0;
    return count;
  }
}
