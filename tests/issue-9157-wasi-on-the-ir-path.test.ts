// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9157) `target: "wasi"` on the IR path, as the package and the command line use it: a command starts with the
// exported `main`, writes on both streams and ends with the status node ends the same program with.
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { WASI } from "node:wasi";
import { afterAll, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const folder = mkdtempSync(join(tmpdir(), "js2-ir-wasi-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let runs = 0;

/** What the command writes on each stream, and its exit status. */
async function run(source: string) {
  // The compiler never waits, and a worker that never does either cannot report to vitest.
  await setImmediate();
  const result = await compile(source, { target: "wasi", ir: true });
  expect(result.errors).toEqual([]);
  const files = ["out", "err"].map((name) => join(folder, `${runs}.${name}`));
  runs++;
  const [stdout, stderr] = files.map((file) => openSync(file, "w"));
  const wasi = new WASI({ version: "preview1", returnOnExit: true, stdout, stderr });
  const instance = await WebAssembly.instantiate(
    new WebAssembly.Module(result.binary as BufferSource),
    wasi.getImportObject() as WebAssembly.Imports,
  );
  const status = wasi.start(instance);
  closeSync(stdout!);
  closeSync(stderr!);
  const [out, err] = files.map((file) => readFileSync(file, "utf8"));
  return { out, err, status };
}

describe("#9157 WASI on the IR path", () => {
  it.each<[what: string, source: string, out: string, err: string, status: number]>([
    ["starts with main", `let n = 1; export function main(): void { console.log("main", n); }`, "main 1\n", "", 0],
    [
      "calls no function of that name that takes or answers something",
      `export function main(): number { console.log("ran"); return 3; } console.log("top");`,
      "top\n",
      "",
      0,
    ],
    [
      "waits for an async main",
      `export async function main(): Promise<void> { await new Promise<void>((r) => setTimeout(r, 5)); console.log("later"); }`,
      "later\n",
      "",
      0,
    ],
    [
      "separates the streams",
      `console.log("out"); console.error("err"); console.warn("warn", 1); console.log("out2");`,
      "out\nout2\n",
      "err\nwarn 1\n",
      0,
    ],
    ["reports an error", `console.log("a"); throw new RangeError("boom");`, "a\n", "RangeError: boom\n", 1],
    ["reports main's error", `export function main(): void { throw new Error("in main"); }`, "", "Error: in main\n", 1],
    [
      "ends at an error in a timer",
      `setTimeout(() => { throw new TypeError("late"); }, 1); setTimeout(() => console.log("never"), 9);`,
      "",
      "TypeError: late\n",
      1,
    ],
    [
      "ends at the first rejection nobody handles",
      `async function f(): Promise<void> { await null; throw new Error("one"); }
       f(); Promise.reject(new Error("zero")).finally(() => {}); setTimeout(() => console.log("never"), 9);`,
      "",
      "Error: one\n",
      1,
    ],
    [
      "takes a rejection that is handled among the same jobs",
      `const p = Promise.reject(new Error("x")); Promise.resolve().then(() => p.catch(() => console.log("caught")));`,
      "caught\n",
      "",
      0,
    ],
    [
      "does not take one that is handled later",
      `const p = Promise.reject(new Error("x")); setTimeout(() => p.catch(() => console.log("caught")), 1);`,
      "",
      "Error: x\n",
      1,
    ],
    [
      "ends when a module waits for what never comes",
      `console.log("a"); await new Promise(() => {}); console.log("b"); export {};`,
      "a\n",
      "Warning: Detected unsettled top-level await\n",
      13,
    ],
  ])("%s", async (_what, source, out, err, status) => {
    expect(await run(source)).toEqual({ out, err, status });
  });
});
