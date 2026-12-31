// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Bytes on their way out, at the end of a list that grows. */
export class ByteWriter {
  #bytes = new Uint8Array(256);
  size = 0;

  byte(value: number): void {
    if (this.size === this.#bytes.length) {
      const bytes = new Uint8Array(2 * this.size);
      bytes.set(this.#bytes);
      this.#bytes = bytes;
    }
    this.#bytes[this.size++] = value;
  }

  uint16(value: number): void {
    this.byte(value >>> 8);
    this.byte(value);
  }

  uint32(value: number): void {
    this.uint16(value >>> 16);
    this.uint16(value);
  }

  /** The characters of `text`, each one byte. */
  text(text: string): void {
    for (let index = 0; index < text.length; index++) this.byte(text.charCodeAt(index));
  }

  bytes(bytes: Uint8Array): void {
    for (const byte of bytes) this.byte(byte);
  }

  take(): Uint8Array {
    return this.#bytes.slice(0, this.size);
  }
}

export const uint32At = (bytes: Uint8Array, at: number): number =>
  ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;

/** Each byte as the character of its number. */
export function textOf(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}
