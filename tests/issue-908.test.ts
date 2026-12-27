// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#908) A module variable is not read again after `result += ...` when nothing uses what the assignment answers.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

describe("#908 a compound assignment to a module variable", () => {
  const SOURCE = `function squared(n: number): number {
  return n * n;
}
let result = 0;
for (let i = 0; i < 10000; i++) {
  result += squared(10);
}
export function getResult(): number {
  return result;
}
`;

  it("emits no read whose value is dropped, also without wasm-opt", async () => {
    const r = await compile(SOURCE, { fileName: "issue-908.ts", optimize: false });
    expect(r.success).toBe(true);
    expect(WebAssembly.validate(r.binary as unknown as BufferSource)).toBe(true);
    // No `global.get` immediately followed by `drop` remains in the text.
    expect(/global\.get[^\n]*\n\s*drop/.test(r.wat)).toBe(false);
  });
});
