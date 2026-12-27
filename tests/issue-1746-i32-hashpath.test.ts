// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1746 — i32-typed string-hash hot path.
//
// The hot loop `hash = (hash * 31 + text.charCodeAt(i)) | 0` may stay in i32: `charCodeAt` gives a code unit in
// [0, 65535] and `hash * 31` is exact in f64, so the i32 wrap equals ToInt32. These rows guard the answers.

import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

const STRING_HASH_SRC = `
/** @param {number} n @returns {number} */
export function run(n) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz012345";
  let text = "";
  for (let i = 0; i < n; i++) {
    const a = (i * 13) & 31;
    const b = (a + 7) & 31;
    text += alphabet.charAt(a);
    text += alphabet.charAt(b);
    text += ";";
  }

  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  return hash | 0;
}
`;

// JS reference, identical semantics to STRING_HASH_SRC.
function runRef(n: number): number {
  const alphabet = "abcdefghijklmnopqrstuvwxyz012345";
  let text = "";
  for (let i = 0; i < n; i++) {
    const a = (i * 13) & 31;
    const b = (a + 7) & 31;
    text += alphabet.charAt(a);
    text += alphabet.charAt(b);
    text += ";";
  }
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  return hash | 0;
}

describe("#1746 i32-typed string-hash hot path", () => {
  const inputs = [0, 1, 2, 3, 5, 10, 20, 50, 100, 256, 1000, 5000, 20000];

  it("matches the JS reference", async () => {
    const exports = await js2Exports(STRING_HASH_SRC, { fileName: "string-hash.js" });
    for (const n of inputs) {
      expect(exports.run!(n), `run(${n})`).toBe(runRef(n));
    }
  });

  it("preserves ToInt32 wrap for large multiplications (soundness guard)", async () => {
    // `(x * 0x7FFFFFFF) | 0` must NOT use the unsafe i32.mul fast path when the
    // true product can exceed 2^53 (the f64-exactness precondition fails). The
    // i32-pure predicate only fires the multiply arm when a small-literal
    // operand (|n| < 2^21) bounds the product. 0x7FFFFFFF is not small, so this
    // exercises the f64 path and must still match JS semantics exactly.
    const src = `
      export function f(x: number): number {
        return (x * 2147483647 + 1) | 0;
      }
    `;
    const exports = await js2Exports(src);
    const ref = (x: number) => (x * 2147483647 + 1) | 0;
    for (const x of [0, 1, 2, 3, 1000, 65535, 0x10000, 0x7fffffff]) {
      expect(exports.f!(x), `f(${x})`).toBe(ref(x));
    }
  });

  it("keeps charCodeAt's own value identical whether arithmetic is i32 or f64", async () => {
    // A bare `s.charCodeAt(i)` (no enclosing | 0) and one inside `| 0` must both
    // report the same code unit — the i32-pure leaf doesn't change the value.
    const src = `
      export function bare(i: number): number {
        const s = "Az09";
        return s.charCodeAt(i);
      }
      export function wrapped(i: number): number {
        const s = "Az09";
        return (s.charCodeAt(i) * 1) | 0;
      }
    `;
    const exports = await js2Exports(src);
    const s = "Az09";
    for (let i = 0; i < s.length; i++) {
      expect(exports.bare!(i), `bare(${i})`).toBe(s.charCodeAt(i));
      expect(exports.wrapped!(i), `wrapped(${i})`).toBe(s.charCodeAt(i));
    }
  });
});
