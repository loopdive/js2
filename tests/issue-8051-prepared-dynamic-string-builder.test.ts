// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8051) `s += xs[i]` where `s` is a text and the elements of `xs` are of any type: the compiler stopped with an error
// of its own.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";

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

  it("builds a text in a typed variable", async () => {
    const result = await compile(TYPED_BUILDER, { fileName: "builder.ts", target: "standalone" });
    expect(result.success).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.run as (n: number) => number)(5)).toBe(10);
  });
});
