// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10227) An optimized program for linear memory has plain function types only. The native build reads no others, and
// an engine without garbage collection knows none.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { decodeModule } from "../src/native/decode-module.js";
import { stdoutOf } from "./helpers/prepared-stdout.js";

const PROGRAM = `
class Leaf { constructor(key) { this.key = key; } get() { return this.key; } }
const names = ["b", "a"].sort();
console.log(names.map((name) => name + new Leaf(1).get()).join());`;

describe("#10227 — an optimized program for linear memory", { timeout: 120_000 }, () => {
  it.each([3, 4] as const)("is one that the native build reads: optimize %s", async (optimize) => {
    const result = await compile(PROGRAM, { ir: true, fileName: "input.js", target: "linear", optimize });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(decodeModule(result.binary).types.length).toBeGreaterThan(1);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource);
    expect(stdoutOf(instance.exports)).toBe("a1,b1\n");
  });
});
