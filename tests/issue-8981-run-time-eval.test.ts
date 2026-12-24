// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8981 — an `eval` of a text known only at run time stops the program where it is reached, not at the start of the
// function that holds it.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";

async function run(source: string): Promise<unknown> {
  const result = await compile(source, {
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    target: "standalone",
    fileName: "eval.ts",
    skipSemanticDiagnostics: true,
  });
  expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(result.binary)), {});
  (exports.__module_init as undefined | (() => void))?.();
  return (exports.test as () => unknown)();
}

const flush = (texts: string) => `
  var waiting = ${texts};
  export function test(): number {
    var done = 0;
    while (waiting.length != 0) { var next = waiting.pop(); eval(next); done++; }
    return done;
  }`;

describe("#8981 eval of a run-time text", () => {
  it("does not stop a function that never reaches it", async () => {
    expect(await run(flush("[]"))).toBe(0);
  });

  it("stops at a String", async () => {
    await expect(run(flush("['done = 7']"))).rejects.toThrow(WebAssembly.RuntimeError);
  });

  it("evaluates the argument once and answers the same object, also as (eval)(x)", async () => {
    const once = "var reads = 0; var held: any = {}; function next(): any { reads++; return held; }";
    expect(await run(`${once} export function test(): number { return (eval)(next()) === held ? reads : -1; }`)).toBe(
      1,
    );
  });

  it("answers any other argument, also as an operand", async () => {
    expect(await run(flush("[1, null]"))).toBe(2);
    expect(await run("var held: any = [41]; export function test(): number { return eval(held[0]) + 1; }")).toBe(42);
  });
});
