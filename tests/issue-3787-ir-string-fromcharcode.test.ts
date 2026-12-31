// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3787 IR ambient String.fromCharCode", () => {
  itAnswersAsNode([
    [
      "host",
      `export function empty(): string {
  return String.fromCharCode();
}

export function single(code: number): string {
  return String.fromCharCode(code);
}

export function pair(a: number, b: number): string {
  return String.fromCharCode(a, b);
}`,
      { empty: [], single: [3], pair: [3, 3] },
    ],
    [
      "applies exact ToUint16 before the native helper",
      `export function code(value: number): number {
  return String.fromCharCode(value).charCodeAt(0);
}`,
      { code: [3] },
    ],
    [
      "uses the propagated numeric ABI for Acorn's unannotated helper shape",
      `function codePointToString(code) {
  if (code <= 0xFFFF) { return String.fromCharCode(code); }
  code -= 0x10000;
  return String.fromCharCode((code >> 10) + 0xD800, (code & 1023) + 0xDC00);
}
/** @param {number} value @returns {string} */
export function codePoint(value) {
  return codePointToString(value);
}`,
      { codePoint: [3] },
    ],
    [
      "does not claim a shadowed String binding as the ambient builtin",
      `export function shadowed(value: number): string {
  const String = { fromCharCode(code: number): string { return code === 65 ? "local" : "other"; } };
  return String.fromCharCode(value);
}`,
      { shadowed: [3] },
    ],
  ]);
});
