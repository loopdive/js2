// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Bytes as they come, given out as many as someone asks for. */
export class ByteQueue {
  #chunks: Uint8Array[] = [];
  size = 0;

  add(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.#chunks.push(bytes);
    this.size += bytes.length;
  }

  /** At most `count` bytes, those that lie together, without a copy. */
  some(count: number): Uint8Array {
    const [first] = this.#chunks;
    const bytes = first!.subarray(0, count);
    if (bytes.length === first!.length) this.#chunks.shift();
    else this.#chunks[0] = first!.subarray(count);
    this.size -= bytes.length;
    return bytes;
  }

  /** So many of those that are there. */
  take(count: number): Uint8Array {
    if (count === 0) return new Uint8Array(0);
    if (this.#chunks[0]!.length >= count) return this.some(count);
    const bytes = new Uint8Array(count);
    for (let at = 0; at < count; ) {
      const part = this.some(count - at);
      bytes.set(part, at);
      at += part.length;
    }
    return bytes;
  }

  clear(): void {
    this.#chunks = [];
    this.size = 0;
  }
}
