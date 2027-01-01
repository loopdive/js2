// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9351) `btoa` and `atob` (HTML Standard §8.3). */
import { DOMException } from "./dom-exception.js";
import { argumentCount, globalValue } from "./values.js";

const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function btoa(input: string): string {
  argumentCount(arguments, 1, 'The "data" argument must be specified');
  const data = `${input}`;
  if (/[^\0-\xff]/.test(data)) throw new DOMException("Invalid character", "InvalidCharacterError");
  let encoded = "";
  for (let at = 0; at < data.length; at += 3) {
    const size = Math.min(3, data.length - at);
    const group = (data.charCodeAt(at) << 16) | ((data.charCodeAt(at + 1) || 0) << 8) | (data.charCodeAt(at + 2) || 0);
    for (let digit = 0; digit < 4; digit++) encoded += digit > size ? "=" : DIGITS[(group >> (18 - 6 * digit)) & 63];
  }
  return encoded;
}

function atob(input: string): string {
  argumentCount(arguments, 1, 'The "data" argument must be specified');
  let data = `${input}`.replace(/[\t\n\f\r ]/g, "");
  if (data.length % 4 === 0) data = data.replace(/==?$/, "");
  if (data.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(data))
    throw new DOMException("The string to be decoded is not correctly encoded.", "InvalidCharacterError");
  return decodeBase64(data);
}

/** Data already validated by atob or Node's forgiving-base64 decoder. */
export function decodeBase64(data: string, bytes?: Uint8Array): string {
  let decoded = "";
  let offset = 0;
  let bits = 0;
  let held = 0;
  for (const digit of data) {
    held = ((held << 6) | DIGITS.indexOf(digit)) & 0xffff;
    bits += 6;
    if (bits < 8) continue;
    bits -= 8;
    const byte = (held >> bits) & 255;
    if (bytes) bytes[offset++] = byte;
    else decoded += String.fromCharCode(byte);
  }
  return decoded;
}

Object.defineProperty(globalThis, "btoa", globalValue(btoa));
Object.defineProperty(globalThis, "atob", globalValue(atob));
