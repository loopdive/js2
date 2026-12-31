// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3744 — IR-native fast path for the `let s = ""; for (...) s += <expr>`
// string-builder loop shape.
//
// An append may grow the string's buffer in place: these rows check the answers across the growth steps.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

async function compileAndInstantiate(src: string, opts: Record<string, unknown>) {
  const r = await compile(src, { fileName: "owned-append.ts", ...opts });
  if (!r.success) {
    throw new Error(`Compile failed:\n${(r.errors ?? []).map((e) => `  L${e.line}: ${e.message}`).join("\n")}`);
  }
  if (!WebAssembly.validate(r.binary)) {
    throw new Error(`Invalid Wasm binary\nWAT:\n${r.wat}`);
  }
  const { instance } = await WebAssembly.instantiate(r.binary, {});
  return {
    exports: instance.exports as unknown as Record<string, CallableFunction>,
  };
}

// Grows past several doubling boundaries (16 -> 32 -> 64 -> ...), exercises
// both the in-place-append fast branch and the grow-a-fresh-array branch
// many times, and reads `s` after the loop (length + charCodeAt) so a wrong
// length/backing-array mixup would surface as a wrong value, not just a trap.
const BUILDER_SRC = `
export function run(n: number): number {
  let s = "";
  for (let i = 0; i < n; i++) {
    s += "ab";
  }
  let hash = 0;
  for (let i = 0; i < s.length; i++) {
    hash = hash + s.charCodeAt(i);
  }
  return hash;
}
`;

function runRef(n: number): number {
  let s = "";
  for (let i = 0; i < n; i++) {
    s += "ab";
  }
  let hash = 0;
  for (let i = 0; i < s.length; i++) {
    hash = hash + s.charCodeAt(i);
  }
  return hash;
}

describe("#3744 IR owned-append string-builder fast path", () => {
  it("owned-append path matches the JS reference across growth boundaries", async () => {
    const { exports } = await compileAndInstantiate(BUILDER_SRC, {
      optimize: 3,
    });
    const run = exports.run as (n: number) => number;
    for (const n of [0, 1, 2, 7, 8, 9, 15, 16, 17, 31, 32, 33, 63, 64, 65, 100, 1000, 5000]) {
      expect(run(n)).toBe(runRef(n));
    }
  });

  it("the actual string-hash benchmark is correct through the IR builder too", async () => {
    const src = `
export function run(n: number): number {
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
    function runRefHash(n: number): number {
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
    const { exports } = await compileAndInstantiate(src, {
      optimize: 3,
    });
    const run = exports.run as (n: number) => number;
    for (const n of [0, 1, 2, 63, 64, 65, 100, 1000, 20000]) {
      expect(run(n)).toBe(runRefHash(n));
    }
  });
});
