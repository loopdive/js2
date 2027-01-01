// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Bytes as they come, given out as many as someone asks for. */
export class ByteQueue {
  #chunks: Uint8Array[] = [];
  /** The place of the first chunk that is still there: to move all others for each one costs too much. */
  #first = 0;
  size = 0;

  add(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.#chunks.push(bytes);
    this.size += bytes.length;
  }

  /** At most `count` bytes, those that lie together, without a copy. */
  some(count: number): Uint8Array {
    const first = this.#chunks[this.#first]!;
    const bytes = first.subarray(0, count);
    if (bytes.length < first.length) this.#chunks[this.#first] = first.subarray(count);
    else if (2 * ++this.#first >= this.#chunks.length) {
      this.#chunks = this.#chunks.slice(this.#first);
      this.#first = 0;
    }
    this.size -= bytes.length;
    return bytes;
  }

  /** So many of those that are there. */
  take(count: number): Uint8Array {
    if (count === 0) return new Uint8Array(0);
    if (this.#chunks[this.#first]!.length >= count) return this.some(count);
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
    this.#first = 0;
    this.size = 0;
  }
}
