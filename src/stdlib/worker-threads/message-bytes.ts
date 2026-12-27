// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10123) The bytes of a message: numbers and texts one after the other, as the machine has them. */

export class ByteWriter {
  private bytes = new Uint8Array(64);
  private view = new DataView(this.bytes.buffer);
  length = 0;

  /** The place of the next `count` bytes. */
  private take(count: number): number {
    const at = this.length;
    this.length += count;
    if (this.length > this.bytes.length) {
      const longer = new Uint8Array(Math.max(this.length, 2 * this.bytes.length));
      longer.set(this.bytes);
      this.bytes = longer;
      this.view = new DataView(longer.buffer);
    }
    return at;
  }

  byte(value: number): void {
    const at = this.take(1);
    this.bytes[at] = value;
  }

  number(value: number): void {
    const at = this.take(8);
    this.view.setFloat64(at, value, true);
  }

  text(value: string): void {
    this.number(value.length);
    const at = this.take(2 * value.length);
    for (let index = 0; index < value.length; index++)
      this.view.setUint16(at + 2 * index, value.charCodeAt(index), true);
  }

  data(value: Uint8Array): void {
    this.number(value.length);
    const at = this.take(value.length);
    this.bytes.set(value, at);
  }

  copyTo(target: Uint8Array): void {
    target.set(this.bytes.subarray(0, this.length));
  }
}

/** Reads what a {@link ByteWriter} wrote. */
export class ByteReader {
  private readonly view: DataView;
  private at = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  }

  private take(count: number): number {
    const { at } = this;
    this.at += count;
    return at;
  }

  byte(): number {
    return this.bytes[this.take(1)]!;
  }

  number(): number {
    return this.view.getFloat64(this.take(8), true);
  }

  text(): string {
    const length = this.number();
    const start = this.take(2 * length);
    let text = "";
    for (let index = 0; index < length; index++)
      text += String.fromCharCode(this.view.getUint16(start + 2 * index, true));
    return text;
  }

  data(): Uint8Array {
    const length = this.number();
    const start = this.take(length);
    return this.bytes.slice(start, start + length);
  }
}
