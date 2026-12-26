// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9396) What a standalone module prints appears on the console of the JavaScript that runs it. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";

const SOURCE = `
console.log("start");
async function later(text: string) { await null; console.log(text); return text; }
later("job of the start");
export function greet(name: string) { console.log("hello " + name); later("job of greet"); return "done"; }
export function twice(x: number) { console.log("one\\ntwo"); return x * 2; }
export function quiet() { return 1; }
export function fail() { console.log("before the error"); throw new Error("no"); }
`;

let printed: unknown[][];
beforeEach(() => {
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args) => void printed.push(args));
});
afterEach(() => vi.restoreAllMocks());

const lines = (): string[] => printed.splice(0).flatMap(([text]) => String(text).split("\n"));
const turn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function compileFor(ir: boolean): Promise<CompileResult> {
  const result = await compile(SOURCE, { fileName: "app.ts", target: "standalone", ir });
  expect(result.errors.filter((error) => error.severity === "error")).toEqual([]);
  return result;
}

describe.each([true, false])("#9396 console output with ir: %s", (ir) => {
  let result: CompileResult;
  beforeAll(async () => {
    result = await compileFor(ir);
  }, 120_000);

  it("shows the start, each call, its promise jobs and the text before an error, each once", async () => {
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, result.importObject);
    expect(lines()).toEqual([]);
    (result.importObject as { __setInstance?: (instance: WebAssembly.Instance) => void }).__setInstance!(instance);
    expect(lines()).toEqual(["start", "job of the start"]);

    const exports = wrapCompiledExports(result, instance);
    expect(lines()).toEqual([]);
    expect(exports.greet("Ada")).toBe("done");
    await turn();
    expect(lines()).toEqual(["hello Ada", "job of greet"]);
    expect(exports.twice(4)).toBe(8);
    expect(lines()).toEqual(["one", "two"]);
    exports.quiet();
    expect(printed).toEqual([]);
    expect(() => exports.fail()).toThrow();
    expect(lines()).toEqual(["before the error"]);
  });

  it("shows the start to a caller that only wraps the exports", async () => {
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    wrapCompiledExports(result, instance);
    expect(lines()).toEqual(["start", "job of the start"]);
  });

  it("hands the lines to an embedder that takes them, and prints nothing", async () => {
    const taken: string[] = [];
    await instantiateStandalone(result, { onStdout: (line) => taken.push(line) });
    expect(taken).toEqual(["start", "job of the start"]);
    expect(printed).toEqual([]);
  });
});
