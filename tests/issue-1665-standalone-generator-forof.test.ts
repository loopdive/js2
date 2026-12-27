// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#1665 standalone Wasm-native generator for-of", () => {
  itAnswersAsNode([
    [
      "for-of over a generator sums yields with no host iterator imports",
      `function* gen() { yield 1; yield 2; }
export function test(): number { let s = 0; for (const x of gen()) s += x; return s; }`,
      { test: [] },
    ],
    [
      "for-of over a generator with three yields and a running product",
      `function* gen() { yield 2; yield 3; yield 4; }
export function test(): number { let p = 1; for (const x of gen()) p *= x; return p; }`,
      { test: [] },
    ],
    [
      "break inside a generator for-of exits early",
      `function* gen() { yield 1; yield 2; yield 3; }
export function test(): number {
  let s = 0;
  for (const x of gen()) { if (x === 3) break; s += x; }
  return s;
}`,
      { test: [] },
    ],
  ]);
});
