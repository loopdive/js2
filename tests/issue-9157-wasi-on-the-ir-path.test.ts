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

/** What the command writes on each stream, and its exit status; `use` has its exports in place of the start. */
async function run(source: string, use?: (exports: Record<string, Function>) => void) {
  // The compiler never waits, and a worker that never does either cannot report to vitest.
  await setImmediate();
  const result = await compile(source, { target: "wasi", ir: true });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  const files = ["out", "err"].map((name) => join(folder, `${runs}.${name}`));
  runs++;
  const [stdout, stderr] = files.map((file) => openSync(file, "w"));
  const wasi = new WASI({ version: "preview1", returnOnExit: true, stdout, stderr });
  const instance = await WebAssembly.instantiate(
    new WebAssembly.Module(result.binary as BufferSource),
    wasi.getImportObject() as WebAssembly.Imports,
  );
  if (use) wasi.finalizeBindings(instance);
  const status = use ? use(instance.exports as Record<string, Function>) : wasi.start(instance);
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
      `export async function main(): Promise<void> { await null; console.log("later"); }`,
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
      "ends when a module waits for what never comes",
      `console.log("a"); await new Promise(() => {}); console.log("b"); export {};`,
      "a\n",
      "Warning: Detected unsettled top-level await\n",
      13,
    ],
    [
      "runs no timer of a module after an error in one",
      `setTimeout(() => { throw new Error("t1"); }, 1); setTimeout(() => { console.log("bad"); throw new Error("t2"); }, 9);
       await new Promise((r) => setTimeout(r, 20)); export {};`,
      "",
      "Error: t1\n",
      1,
    ],
    [
      "runs the jobs, but no timer, after main's error",
      `export function main(): void {
         setTimeout(() => console.log("bad"), 1); Promise.resolve().then(() => console.log("job")); Promise.reject(1); throw new Error("mm");
       }`,
      "job\n",
      "Error: mm\n",
      1,
    ],
    ["leaves out an empty name", `const e = new Error("m"); e.name = ""; throw e;`, "", "m\n", 1],
    [
      "survives a getter of the thrown value",
      `throw { get name() { throw new Error("inner"); } };`,
      "",
      "Uncaught exception\n",
      1,
    ],
    ["leaves out a main with parameters", `export function main(n = 1): void { console.log(n); }`, "", "", 0],
  ])("%s", async (_what, source, out, err, status) => {
    expect(await run(source)).toEqual({ out, err, status });
  });

  it("starts with the first call of an export, which waits for its timers", async () => {
    const source = `let calls = 0; console.log("top");
      export function next(by: number): number { setTimeout(() => console.log("timer", calls), 1); return (calls += by); }`;
    const { out } = await run(source, ({ next, _start }) => {
      expect([next!(2), next!(3)]).toEqual([2, 5]);
      _start!();
    });
    expect(out).toBe("top\ntimer 2\ntimer 5\n");
  });

  it("answers for a program that runs nothing", async () => {
    const { out } = await run("export function add(a: number, b: number): number { return a + b; }", ({ add }) =>
      expect(add!(3, 4)).toBe(7),
    );
    expect(out).toBe("");
  });
});
