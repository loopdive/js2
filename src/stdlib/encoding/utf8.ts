// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287, #9339) Text as UTF-8 and back, for the libraries of the Encoding Standard and of `node:fs`. */

const REPLACEMENT = 0xfffd;

/** The code points of `text`; a surrogate that is alone has none in UTF-8. */
const wellFormed = (point: number): number => (point >= 0xd800 && point < 0xe000 ? REPLACEMENT : point);

const sizeOf = (point: number): number => (point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4);

export function utf8Bytes(text: string): Uint8Array<ArrayBuffer> {
  let size = 0;
  for (let index = 0; index < text.length; index++) {
    const point = text.codePointAt(index)!;
    if (point >= 0x10000) index++;
    size += sizeOf(point);
  }
  const bytes = new Uint8Array(size);
  let to = 0;
  for (let index = 0; index < text.length; index++) {
    const point = wellFormed(text.codePointAt(index)!);
    if (point >= 0x10000) index++;
    const length = sizeOf(point);
    if (length === 1) {
      bytes[to++] = point;
      continue;
    }
    bytes[to++] = (length === 2 ? 0xc0 : length === 3 ? 0xe0 : 0xf0) | (point >> (6 * (length - 1)));
    for (let left = length - 2; left >= 0; left--) bytes[to++] = 0x80 | ((point >> (6 * left)) & 0x3f);
  }
  return bytes;
}

/** The UTF-8 decoder of the Encoding Standard: a character may arrive in several pieces. */
export class Utf8Decoder {
  private point = 0;
  private needed = 0;
  private lower = 0x80;
  private upper = 0xbf;

  /** `isFatal`: throws at what is not UTF-8 instead of putting a character in its place. */
  constructor(private readonly isFatal = false) {}

  /** The text of `bytes`, but for a character that is not complete yet. */
  write(bytes: ArrayLike<number>): string {
    let text = "";
    for (let index = 0; index < bytes.length; index++) {
      const byte = +bytes[index]!;
      if (this.needed > 0) {
        if (byte < this.lower || byte > this.upper) {
          text += this.end();
          // It may begin a character itself.
          index--;
          continue;
        }
        this.begin(this.needed - 1, this.point * 64 + (byte & 0x3f));
        if (this.needed === 0) text += String.fromCodePoint(this.point);
      } else if (byte < 0x80) text += String.fromCharCode(byte);
      else if (byte >= 0xc2 && byte < 0xe0) this.begin(1, byte & 0x1f);
      else if (byte >= 0xe0 && byte < 0xf0)
        this.begin(2, byte & 0x0f, byte === 0xe0 ? 0xa0 : 0x80, byte === 0xed ? 0x9f : 0xbf);
      else if (byte >= 0xf0 && byte < 0xf5)
        this.begin(3, byte & 0x07, byte === 0xf0 ? 0x90 : 0x80, byte === 0xf4 ? 0x8f : 0xbf);
      else text += this.malformed();
    }
    return text;
  }

  /** What stands for a character that stays incomplete. */
  end(): string {
    const cut = this.needed > 0;
    this.begin(0, 0);
    return cut ? this.malformed() : "";
  }

  private malformed(): string {
    if (this.isFatal) throw new TypeError("The encoded data was not valid for encoding utf-8");
    return "\ufffd";
  }

  /** The next byte of the character has to be from `lower` to `upper`. */
  private begin(needed: number, point: number, lower = 0x80, upper = 0xbf): void {
    this.needed = needed;
    this.point = point;
    this.lower = lower;
    this.upper = upper;
  }
}
