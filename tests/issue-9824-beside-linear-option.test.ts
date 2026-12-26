// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9824) `besideLinear`: one call of `compile` gives the program for WasmGC and for linear memory.
import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";

const PROGRAMS = {
  "a script, compiled once for both": `
    let text = ""; for (const word of ["a", "b"]) text += word.toUpperCase();
    if (text !== "AB") throw new Error(text);`,
  "a module with an export, whose bridge to JavaScript differs": `
    export function greet(name: string): string { return "Hello " + name; }`,
};

/** What two compiles of one program share, without the getter that builds the imports. */
const plain = ({ importObject: _imports, linear: _linear, ...result }: CompileResult) => result;

describe("#9824 besideLinear", { timeout: 120_000 }, () => {
  it.each(Object.entries(PROGRAMS))("gives what two compiles give: %s", async (_name, source) => {
    const both = await compile(source, { ir: true, besideLinear: true });
    expect(both.linear?.errors).toEqual([]);
    expect(plain(both)).toEqual(plain(await compile(source, { ir: true })));
    expect(plain(both.linear!)).toEqual(plain(await compile(source, { ir: true, target: "linear" })));
  });

  it("refuses another target than standalone, and the direct path", async () => {
    const linear = await compile("1;", { ir: true, target: "linear", besideLinear: true });
    expect(linear.errors.map(({ message }) => message).join()).toContain(`'besideLinear' with target "linear"`);
    await expect(compile("1;", { ir: false, besideLinear: true })).rejects.toThrow("needs the IR path");
  });
});
