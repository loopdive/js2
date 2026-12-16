// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8051 — `let s = ""; for (…) s += xs[i]` over an inferred string array literal. The Prepared path widens `s` to the
// dynamic carrier, so its append is the dynamic `+`; the slot must stay an ordinary slot instead of an owned-append
// builder (#7291), whose verifier threw `PreparedIrProgramInvariantError` on that write. (#8068) The owned-append proof
// itself leaves a carrier local out, so no lowering site decides the builder role on its own; a typed `let s = ""`
// builder keeps it.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { pinPerfFlags } from "./helpers/pin-perf-flags.js";

// (#4157) The IR inliner would inline `run` away; the builder slot is read off its own body.
pinPerfFlags({ JS2WASM_IR_INLINE: "0" });

const TYPED_BUILDER = `
export function run(n: number): number {
  let s = "";
  for (let i = 0; i < n; i++) s += "ab";
  return s.length;
}
`;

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

  it("keeps the builder role of a typed string binding (#8068)", async () => {
    const result = await compile(TYPED_BUILDER, { fileName: "builder.ts", target: "wasi", nativeStrings: true });
    expect(result.success).toBe(true);
    expect(result.irCompiledFuncs ?? []).toContain("run");
    expect(result.wat).toMatch(/\$slot_s\$buf/);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.run as (n: number) => number)(5)).toBe(10);
  });
});
