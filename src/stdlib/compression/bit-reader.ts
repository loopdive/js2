// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Bits of data that comes in parts, the lowest first. */
export class BitReader {
  #bytes: Uint8Array = new Uint8Array(0);
  /** The next byte that is not among the held bits. */
  at = 0;
  held = 0;
  count = 0;

  /** Goes on with `bytes`. */
  open(bytes: Uint8Array): void {
    this.#bytes = bytes;
    this.at = 0;
  }

  get left(): number {
    return this.#bytes.length - this.at;
  }

  /** Whether `count` bits are held now, at most 24; without them nothing is lost. */
  has(count: number): boolean {
    while (this.count < count) {
      if (this.at === this.#bytes.length) return false;
      this.held |= this.#bytes[this.at++]! << this.count;
      this.count += 8;
    }
    return true;
  }

  /** The next `count` bits, which are held. */
  take(count: number): number {
    const bits = this.held & ((1 << count) - 1);
    this.drop(count);
    return bits;
  }

  drop(count: number): void {
    this.held >>>= count;
    this.count -= count;
  }

  /** Skips to the end of a byte. */
  align(): void {
    this.drop(this.count % 8);
  }

  /** Hands back the whole bytes that are held and came with the last `bytes`. */
  giveBack(): void {
    const whole = Math.min(this.count >> 3, this.at);
    this.at -= whole;
    this.count -= 8 * whole;
    this.held &= (1 << this.count) - 1;
  }

  /** Moves whole bytes, where no bits are held, and says how many. */
  copy(target: Uint8Array): number {
    const count = Math.min(target.length, this.left);
    target.set(this.#bytes.subarray(this.at, this.at + count));
    this.at += count;
    return count;
  }
}
