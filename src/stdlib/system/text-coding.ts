// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) Text as bytes and back, in the encodings of node that programs use for input and output. */

export type Encoding = string | null | undefined;

const REPLACEMENT = 0xfffd;

/** The code points of `text`; a surrogate that is alone has none in UTF-8. */
const wellFormed = (point: number): number => (point >= 0xd800 && point < 0xe000 ? REPLACEMENT : point);

const sizeOf = (point: number): number => (point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4);

function utf8Bytes(text: string): Uint8Array {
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
        this.lower = 0x80;
        this.upper = 0xbf;
        this.point = this.point * 64 + (byte & 0x3f);
        if (--this.needed === 0) text += String.fromCodePoint(this.point);
      } else if (byte < 0x80) text += String.fromCharCode(byte);
      else if (byte >= 0xc2 && byte < 0xe0) this.begin(1, byte & 0x1f);
      else if (byte >= 0xe0 && byte < 0xf0) {
        this.begin(2, byte & 0x0f);
        if (byte === 0xe0) this.lower = 0xa0;
        if (byte === 0xed) this.upper = 0x9f;
      } else if (byte >= 0xf0 && byte < 0xf5) {
        this.begin(3, byte & 0x07);
        if (byte === 0xf0) this.lower = 0x90;
        if (byte === 0xf4) this.upper = 0x8f;
      } else text += "\ufffd";
    }
    return text;
  }

  /** What stands for a character that stays incomplete. */
  end(): string {
    const cut = this.needed > 0;
    this.begin(0, 0);
    this.lower = 0x80;
    this.upper = 0xbf;
    return cut ? "\ufffd" : "";
  }

  private begin(needed: number, point: number): void {
    this.needed = needed;
    this.point = point;
  }
}

const ENCODINGS: Record<string, string> = {
  utf8: "utf8",
  "utf-8": "utf8",
  latin1: "latin1",
  binary: "latin1",
  ascii: "latin1",
  hex: "hex",
};

/** The one name of an encoding, by any of its names. */
export function encodingOf(encoding: Encoding): string {
  const known = ENCODINGS[String(encoding ?? "utf8").toLowerCase()];
  if (known === undefined) throw new TypeError(`Unknown encoding: ${encoding}`);
  return known;
}

export function encode(text: string, encoding?: Encoding): Uint8Array {
  const kind = encodingOf(encoding);
  if (kind === "utf8") return utf8Bytes(text);
  if (kind === "latin1") return Uint8Array.from({ length: text.length }, (_, index) => text.charCodeAt(index));
  return Uint8Array.from({ length: text.length >> 1 }, (_, index) =>
    parseInt(text.slice(index * 2, index * 2 + 2), 16),
  );
}

export function decode(bytes: ArrayLike<number>, encoding?: Encoding): string {
  const kind = encodingOf(encoding);
  if (kind === "utf8") {
    const decoder = new Utf8Decoder();
    return decoder.write(bytes) + decoder.end();
  }
  let text = "";
  for (let index = 0; index < bytes.length; index++) {
    const byte = +bytes[index]!;
    text += kind === "hex" ? byte.toString(16).padStart(2, "0") : String.fromCharCode(byte);
  }
  return text;
}

/** The bytes of all chunks in one. */
export function joined(chunks: readonly Uint8Array[]): Buffer {
  const whole = new Buffer(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return whole;
}

/** The bytes that node hands to a program: `toString` decodes them. */
export class Buffer extends Uint8Array {
  toString(encoding?: Encoding): string {
    return decode(this, encoding);
  }
}
