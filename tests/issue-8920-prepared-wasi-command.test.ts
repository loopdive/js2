// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8920) A Prepared program as a WASI command, on both backends, run by Node's own WASI host: it prints through
// `fd_write` when `_start` or an exported function ends.
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WASI } from "node:wasi";
import { afterAll, describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";

const BACKENDS = {
  wasmgc: { target: "wasi" },
  linear: { target: "linear", environment: "wasi" },
} as const;

const folder = mkdtempSync(join(tmpdir(), "js2-wasi-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

async function build(source: string, backend: keyof typeof BACKENDS, fileName = "program.ts") {
  const result = await compile(source, {
    fileName,
    allowJs: true,
    ...BACKENDS[backend],
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return new WebAssembly.Module(result.binary as BufferSource);
}

/** Runs `_start`, then `after`; what the program wrote, and what ended it. */
async function run(module: WebAssembly.Module, after?: (exports: Record<string, Function>) => void) {
  const file = join(folder, "stdout");
  const stdout = openSync(file, "w");
  const wasi = new WASI({ version: "preview1", stdout });
  let thrown: unknown;
  try {
    const instance = await WebAssembly.instantiate(module, wasi.getImportObject() as WebAssembly.Imports);
    wasi.start(instance);
    after?.(instance.exports as Record<string, Function>);
  } catch (error) {
    thrown = error;
  } finally {
    closeSync(stdout);
  }
  return { bytes: readFileSync(file), thrown };
}

describe.each(["wasmgc", "linear"] as const)("#8920 a WASI command on %s", (backend) => {
  it("prints text of every UTF-8 length, more than one chunk of it, and a surrogate that is alone", async () => {
    const source = `
      console.log("aä€😀", "\\ud83d|\\ude00");
      const row = "€😀".repeat(100);
      for (let i = 0; i < 20; i++) console.log(i, row);
    `;
    const module = await build(source, backend);
    expect(WebAssembly.Module.imports(module)).toEqual([
      { module: "wasi_snapshot_preview1", name: "fd_write", kind: "function" },
    ]);
    const { bytes, thrown } = await run(module);
    expect(thrown).toBeUndefined();
    const rows = Array.from({ length: 20 }, (_, i) => `${i} ${"€😀".repeat(100)}\n`);
    expect(bytes.toString()).toBe(`aä€😀 \ufffd|\ufffd\n${rows.join("")}`);
  });

  it("hands over the text before an exception ends the program", async () => {
    const { bytes, thrown } = await run(await build(`console.log("before"); throw new Error("no");`, backend));
    expect(bytes.toString()).toBe("before\n");
    expect(thrown).toBeInstanceOf(WebAssembly.Exception);
  });

  it("hands over only the new text when an exported function ends", async () => {
    const source = `
      let calls = 0;
      console.log("start");
      export function twice(n: number): number { console.log("call", ++calls); return n * 2; }
    `;
    const { bytes, thrown } = await run(await build(source, backend), ({ twice }) => {
      expect([twice!(4), twice!(5)]).toEqual([8, 10]);
    });
    expect(thrown).toBeUndefined();
    expect(bytes.toString()).toBe("start\ncall 1\ncall 2\n");
  });

  it("asks the host for nothing where the program prints nothing", async () => {
    const module = await build("export function add(a: number, b: number): number { return a + b; }", backend);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const { thrown } = await run(module, ({ add }) => expect(add!(2, 3)).toBe(5));
    expect(thrown).toBeUndefined();
  });

  it("waits and reads the time of the host, and hands over the text before it waits", async () => {
    const source = `
      const start = Date.now();
      console.log(new Date().getFullYear() >= 2026, Math.random() !== Math.random());
      const kept = [];
      setTimeout(() => console.log("late", kept.join(), Date.now() - start >= 60), 60);
      setTimeout(() => { for (let i = 0; i < 3; i++) kept.push("k" + i); console.log("early"); }, 20);
      const pause = new Int32Array(new SharedArrayBuffer(4));
      const before = Date.now();
      console.log(Atomics.wait(pause, 0, 0, 10), Date.now() - before >= 9);
    `;
    const module = await build(source, backend, "program.js");
    const { bytes, thrown } = await run(module);
    expect(thrown).toBeUndefined();
    expect(bytes.toString()).toBe("true true\ntimed-out true\nearly\nlate k0,k1,k2 true\n");
  });
});
