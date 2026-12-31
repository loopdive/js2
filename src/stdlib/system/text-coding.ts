// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) Text as bytes and back, in the encodings of node that programs use for input and output. */
import { Utf8Decoder, utf8Bytes } from "../encoding/utf8.js";

export type Encoding = string | null | undefined;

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
  // In a module of the library nothing says that `text` is one, and each of its methods would be looked up.
  const units = "" + text;
  if (kind === "hex")
    return Uint8Array.from({ length: units.length >> 1 }, (_, index) =>
      parseInt(units.slice(index * 2, index * 2 + 2), 16),
    );
  const { length } = units;
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index++) bytes[index] = units.charCodeAt(index);
  return bytes;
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
