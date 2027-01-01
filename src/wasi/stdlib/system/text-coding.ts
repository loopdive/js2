// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) Text as bytes and back, in the encodings of node that programs use for input and output. */
import { Utf8Decoder, utf8Bytes } from "../../../stdlib/encoding/utf8.js";
import { BYTES, BYTES_SIZE, __js2b_load, __js2b_load_word, loadText, storeBytes } from "./memory.js";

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

/** What `decoder` makes of `length` bytes of the shared memory. ASCII, which no longer sequence contains, is copied. */
function written(decoder: Utf8Decoder, address: number, length: number): string {
  const end = address + length;
  let text = "";
  let at = address;
  while (at < end) {
    const from = at;
    while (at + 4 <= end && (__js2b_load_word(at) & 0x80808080) === 0) at += 4;
    while (at < end && __js2b_load(at) < 0x80) at++;
    if (at > from) text += decoder.end() + loadText(from, at - from);
    for (; at < end && __js2b_load(at) >= 0x80; at++) text += decoder.write([__js2b_load(at)]);
  }
  return text;
}

/** The text that is UTF-8 in `length` bytes of the shared memory, which stays as it is. */
export function textAt(address: number, length: number): string {
  const decoder = new Utf8Decoder();
  return written(decoder, address, length) + decoder.end();
}

/** Goes by way of the shared memory, which is faster than byte by byte: what a call of the host left there is lost. */
export function decode(bytes: Uint8Array, encoding?: Encoding): string {
  const kind = encodingOf(encoding);
  const { length } = bytes;
  let text = "";
  if (kind === "hex") return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const decoder = new Utf8Decoder();
  for (let from = 0; from < length; from += BYTES_SIZE) {
    const count = storeBytes(BYTES, bytes, from, Math.min(BYTES_SIZE, length - from));
    text += kind === "utf8" ? written(decoder, BYTES, count) : loadText(BYTES, count);
  }
  return text + decoder.end();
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
