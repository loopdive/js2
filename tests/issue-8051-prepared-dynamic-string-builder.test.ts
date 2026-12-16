// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8051 — `let s = ""; for (…) s += xs[i]` over an inferred string array literal. The Prepared path widens `s` to the
// dynamic carrier, so its append is the dynamic `+`; the slot must stay an ordinary slot instead of an owned-append
// builder (#7291), whose verifier threw `PreparedIrProgramInvariantError` on that write.
import { describe, expect, it } from "vitest";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";

const SOURCE = `
export function run(n: number): number {
  const chunks = ["var a = 1; ", "function f(x) { return x + a; }"];
  let input = "";
  for (let c = 0; c < chunks.length; c++) input += chunks[c];
  return input === "var a = 1; function f(x) { return x + a; }" ? n : -1;
}
`;

describe("#8051 Prepared string append to a dynamic-widened binding", () => {
  it("compiles on standalone and builds the same string as JS", async () => {
    const result = await compileMulti({ "entry.ts": SOURCE }, "entry.ts", {
      target: "standalone",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.success).toBe(true);
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.run as (n: number) => number)(7)).toBe(7);
  });
});
