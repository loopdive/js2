// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9339) `TextDecoder` of the global object, for UTF-8, UTF-16LE, UTF-16BE and windows-1252. */
import { Utf8Decoder } from "./utf8.js";

interface Coder {
  write(bytes: ArrayLike<number>, stream: boolean): string;
  /** The text of what is left when no more bytes come. */
  end(): string;
}

/** What windows-1252 has at 0x80 to 0x9f, where Latin-1 has control characters. */
const WINDOWS =
  "\u20ac\x81\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\x8d\u017d\x8f" +
  "\x90\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\x9d\u017e\u0178";

const windowsDecoder: Coder = {
  write(bytes) {
    let text = "";
    for (let index = 0; index < bytes.length; index++) {
      const byte = +bytes[index]!;
      text += byte >= 0x80 && byte < 0xa0 ? WINDOWS[byte - 0x80] : String.fromCharCode(byte);
    }
    return text;
  },
  end: () => "",
};

/** Lone surrogates become replacement characters; one that waits for its other half may arrive in the next piece. */
class Utf16Decoder implements Coder {
  private first = -1;
  private lead = 0;

  constructor(
    private readonly isFatal: boolean,
    private readonly bigEndian: boolean,
  ) {}

  write(bytes: ArrayLike<number>, stream: boolean): string {
    let first = this.first;
    let lead = this.lead;
    this.reset();
    let text = "";
    let index = 0;
    while (index < bytes.length) {
      if (first < 0) first = +bytes[index++]!;
      if (index === bytes.length) break;
      const second = +bytes[index++]!;
      const unit = this.bigEndian ? first * 256 + second : second * 256 + first;
      if (unit >= 0xdc00 && unit < 0xe000) {
        text += lead > 0 ? String.fromCharCode(lead, unit) : this.malformed();
        lead = 0;
      } else {
        // A pair ending before byte four began in a previous chunk. On a fatal
        // streaming error Node retains the first byte of the rejected second unit.
        if (lead > 0) text += this.malformed(stream && index < 4 ? first : -1);
        lead = unit >= 0xd800 && unit < 0xdc00 ? unit : 0;
        if (lead === 0) text += String.fromCharCode(unit);
      }
      first = -1;
    }
    this.first = first;
    this.lead = lead;
    return text;
  }

  end(): string {
    const cut = this.first >= 0 || this.lead > 0;
    this.reset();
    return cut ? this.malformed() : "";
  }

  private reset(): void {
    this.first = -1;
    this.lead = 0;
  }

  private malformed(pendingByte = -1): string {
    if (this.isFatal) {
      this.first = pendingByte;
      const encoding = this.bigEndian ? "utf-16be" : "utf-16le";
      throw new TypeError(`The encoded data was not valid for encoding ${encoding}`);
    }
    return "\ufffd";
  }
}

const LABELS: Record<string, readonly string[]> = {
  "utf-8": ["utf-8", "utf8", "unicode-1-1-utf-8", "unicode11utf8", "unicode20utf8", "x-unicode20utf8"],
  "utf-16le": ["utf-16le", "utf-16", "ucs-2", "unicode", "csunicode", "iso-10646-ucs-2", "unicodefeff"],
  "utf-16be": ["utf-16be", "unicodefffe"],
  "windows-1252": ["windows-1252", "latin1", "iso-8859-1", "ascii", "us-ascii", "l1", "cp1252", "iso8859-1"],
};

function encodingOf(label: string): string {
  // Encoding labels ignore only leading and trailing ASCII whitespace.
  const spaces = " \t\n\f\r";
  let start = 0;
  let end = label.length;
  while (start < end && spaces.includes(label[start]!)) start++;
  while (end > start && spaces.includes(label[end - 1]!)) end--;
  const sought = label.slice(start, end).toLowerCase();
  for (const encoding of Object.keys(LABELS)) if (LABELS[encoding]!.includes(sought)) return encoding;
  throw new RangeError(`The "${label}" encoding is not supported`);
}

function coderOf(encoding: string, isFatal: boolean): Coder {
  if (encoding === "utf-8") return new Utf8Decoder(isFatal);
  if (encoding === "utf-16le" || encoding === "utf-16be") return new Utf16Decoder(isFatal, encoding === "utf-16be");
  return windowsDecoder;
}

function bytesOf(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  throw new TypeError('The "input" argument must be an instance of ArrayBuffer or ArrayBufferView.');
}

class TextDecoder {
  readonly encoding: string;
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;
  readonly #coder: Coder;
  /** Whether a byte order mark may still come, which is no part of the text. */
  #isAtStart = true;

  constructor(label = "utf-8", options: TextDecoderOptions = {}) {
    this.encoding = encodingOf(String(label));
    this.fatal = Boolean(options.fatal);
    this.ignoreBOM = Boolean(options.ignoreBOM);
    this.#coder = coderOf(this.encoding, this.fatal);
  }

  decode(input?: ArrayBuffer | ArrayBufferView, options?: TextDecodeOptions): string {
    const bytes = input === undefined ? undefined : bytesOf(input);
    const goesOn = options?.stream === true;
    // A final call ends the stream even if decoding throws.
    const atStart = this.#isAtStart;
    if (!goesOn) this.#isAtStart = true;
    let text = bytes === undefined ? "" : this.#coder.write(bytes, goesOn);
    if (!goesOn) text += this.#coder.end();
    if (atStart && text !== "") {
      if (goesOn) this.#isAtStart = false;
      if (!this.ignoreBOM && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    return text;
  }
}
// As in Node, a loop over the global object does not see it.
Object.defineProperty(globalThis, "TextDecoder", { value: TextDecoder, writable: true, configurable: true });
