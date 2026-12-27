// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9915) One call of `compile` gives a WASI command for WasmGC, for linear memory and for a native program. Each has
// to be what a compile of its own gives, also where linear memory takes steps that WasmGC has no use for.
import { describe, expect, it } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";

const PROGRAMS = {
  "text and objects": `
    const words = new Map([["a", 1], ["b", 2]]);
    console.log([...words.keys()].join().toUpperCase() + String(words.get("b")));`,
  "a loop that linear memory calculates in wide vectors": `
    const n = 64, a = new Float64Array(n), b = new Float64Array(n);
    for (let i = 0; i < n; i++) a[i] = i;
    for (let i = 0; i < n; i++) b[i] = a[i] * 2 + a[i];
    console.log(b[5]);`,
  "an object that lives only within a call": `
    class Pair { constructor(a, b) { this.a = a; this.b = b; } sum() { return this.a + this.b; } }
    function add(a, b) { return new Pair(a, b).sum(); }
    let total = 0; for (let i = 0; i < 100; i++) total = add(total, i);
    console.log(total);`,
};

const OPTIONS: CompileOptions = { ir: true, emitWat: false, skipSemanticDiagnostics: true, fileName: "program.js" };
const bytes = async (source: string, options: CompileOptions) => {
  const result = await compile(source, { ...OPTIONS, ...options });
  expect(result.errors).toEqual([]);
  return Buffer.from(result.binary);
};

describe("#9915 besideNative", { timeout: 240_000 }, () => {
  it.each(Object.entries(PROGRAMS))("gives what three compiles give: %s", async (_name, source) => {
    const all = await compile(source, { ...OPTIONS, target: "wasi", besideLinear: true, besideNative: true });
    expect([...all.errors, ...all.linear!.errors, ...all.native!.errors]).toEqual([]);
    const linear = { target: "linear", environment: "wasi" } as const;
    expect(Buffer.from(all.binary).equals(await bytes(source, { target: "wasi" }))).toBe(true);
    expect(Buffer.from(all.linear!.binary).equals(await bytes(source, linear))).toBe(true);
    expect(Buffer.from(all.native!.binary).equals(await bytes(source, { ...linear, laneWidth: "open" }))).toBe(true);
  });

  it("refuses another target than wasi, and the direct path", async () => {
    const standalone = await compile("1;", { ir: true, besideNative: true });
    expect(standalone.errors.map(({ message }) => message).join()).toContain("'besideNative' with target");
    await expect(compile("1;", { ir: false, besideNative: true })).rejects.toThrow("needs the IR path");
  });
});
