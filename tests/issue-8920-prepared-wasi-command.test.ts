// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8920) A Prepared program as a WASI command, on both backends, run by Node's own WASI host: it prints through
// `fd_write` when `_start` or an exported function ends.
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { WASI } from "node:wasi";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { compile } from "../src/test262/test262-prepared-entry.js";

const BACKENDS = {
  wasmgc: { target: "wasi" },
  linear: { target: "linear", environment: "wasi" },
} as const;

const folder = mkdtempSync(join(tmpdir(), "js2-wasi-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
// A test may end right after a compile: let the worker report it before the file ends.
afterEach(() => setImmediate());

const compiled = (source: string, backend: keyof typeof BACKENDS, fileName = "program.ts") =>
  compile(source, {
    fileName,
    allowJs: true,
    ...BACKENDS[backend],
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });

async function build(source: string, backend: keyof typeof BACKENDS, fileName?: string) {
  // The compiler never waits, and a worker that never does either cannot report to vitest.
  await setImmediate();
  const result = await compiled(source, backend, fileName);
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return new WebAssembly.Module(result.binary as BufferSource);
}

/** Runs `_start`, then `after`; what the program wrote, its exit status and what ended it otherwise. */
async function run(module: WebAssembly.Module, after?: (exports: Record<string, Function>) => void) {
  const file = join(folder, "stdout");
  const stdout = openSync(file, "w");
  const wasi = new WASI({ version: "preview1", returnOnExit: true, stdout });
  let thrown: unknown;
  let status: number | undefined;
  try {
    const instance = await WebAssembly.instantiate(module, wasi.getImportObject() as WebAssembly.Imports);
    status = wasi.start(instance);
    after?.(instance.exports as Record<string, Function>);
  } catch (error) {
    thrown = error;
  } finally {
    closeSync(stdout);
  }
  return { bytes: readFileSync(file), thrown, status };
}

/** Runs `_start` on a host whose `fd_write` answers from `errors` first, then takes `most` bytes; what it took. */
async function runOnPipe(module: WebAssembly.Module, most: number, errors: number[] = []) {
  let taken = "";
  let polls = 0;
  const wasi_snapshot_preview1 = {
    fd_write(_fd: number, vector: number, _count: number, written: number): number {
      const error = errors.shift();
      if (error) return error;
      const length = Math.min(most, memory.getUint32(vector + 4, true));
      taken += Buffer.from(memory.buffer, memory.getUint32(vector, true), length).toString("latin1");
      memory.setUint32(written, length, true);
      return 0;
    },
    poll_oneoff(subscription: number, event: number): number {
      polls++;
      expect([memory.getUint8(subscription + 8), memory.getUint32(subscription + 16, true)]).toEqual([2, 1]);
      memory.setUint16(event + 8, 0, true);
      return 0;
    },
    proc_exit(): void {},
  };
  const { exports } = await WebAssembly.instantiate(module, { wasi_snapshot_preview1 });
  const memory = new DataView((exports.memory as WebAssembly.Memory).buffer);
  (exports._start as Function)();
  return { taken, polls };
}

describe.each(["wasmgc", "linear"] as const)("#8920 a WASI command on %s", (backend) => {
  it("prints text of every UTF-8 length, more than one chunk of it, and a surrogate that is alone", async () => {
    const source = `
      console.log("aä€😀", "\\ud83d|\\ude00");
      const row = "€😀".repeat(100);
      for (let i = 0; i < 20; i++) console.log(i, row);
    `;
    const module = await build(source, backend);
    expect(WebAssembly.Module.imports(module).map(({ module, name }) => `${module}.${name}`)).toEqual([
      "wasi_snapshot_preview1.fd_write",
      "wasi_snapshot_preview1.poll_oneoff",
      "wasi_snapshot_preview1.proc_exit",
    ]);
    const { bytes, thrown } = await run(module);
    expect(thrown).toBeUndefined();
    const rows = Array.from({ length: 20 }, (_, i) => `${i} ${"€😀".repeat(100)}\n`);
    expect(bytes.toString()).toBe(`aä€😀 \ufffd|\ufffd\n${rows.join("")}`);
  });

  it("hands over the text before an exception ends the program", async () => {
    const { bytes, thrown, status } = await run(await build(`console.log("before"); throw new Error("no");`, backend));
    expect({ text: bytes.toString(), thrown, status }).toEqual({ text: "before\n", thrown: undefined, status: 1 });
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

  it("draws other random numbers in every run", async () => {
    const module = await build("console.log(Math.random());", backend, "program.js");
    const [first, second] = [await run(module), await run(module)];
    expect(first.bytes.toString()).not.toBe(second.bytes.toString());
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

  it("does not wait for a timer that does not keep the program running", async () => {
    const source = `setTimeout(() => console.log("never"), 60_000).unref(); setTimeout(() => console.log("30"), 30);`;
    const { bytes, thrown } = await run(await build(source, backend, "program.js"));
    expect(thrown).toBeUndefined();
    expect(bytes.toString()).toBe("30\n");
  }, 50_000);

  it("prints from many calls without keeping the text, beside functions that end like its own", async () => {
    const source = `
      function my__stdout_prepare(n: number): string { return "line " + n; }
      export function call(n: number): void { console.log(my__stdout_prepare(n)); }
    `;
    const CALLS = 20_000;
    const { bytes, thrown } = await run(await build(source, backend), ({ call }) => {
      for (let i = 0; i < CALLS; i++) call!(i);
    });
    expect(thrown).toBeUndefined();
    expect(bytes.toString()).toBe(Array.from({ length: CALLS }, (_, i) => `line ${i}\n`).join(""));
  }, 100_000);

  it("waits for a pipe that is full, and stops where the host refuses the text", async () => {
    const text = "abcdefghij".repeat(1000);
    const module = await build(`console.log("abcdefghij".repeat(1000));`, backend);
    const [AGAIN, PIPE] = [6, 64];
    expect(await runOnPipe(module, 1000, [AGAIN, 0, AGAIN, AGAIN])).toEqual({ taken: `${text}\n`, polls: 3 });
    const { taken } = await runOnPipe(module, 1000, [0, PIPE]);
    expect(taken).toBe(text.slice(0, 1000));
    expect(await runOnPipe(module, 0)).toEqual({ taken: "", polls: 0 });
  });

  it.each([
    ["console.log(1);", ["fd_write", "poll_oneoff"], 0],
    ['console.log(1); throw new Error("no");', ["fd_write", "poll_oneoff", "proc_exit"], 1],
  ] as const)("names exactly the host calls for %s", async (source, names, expectedStatus) => {
    // Direct numeric output needs no exception handler. An uncaught error still asks the host to exit.
    const { binary, hostImportInventory } = await compiled(source, backend);
    const module = new WebAssembly.Module(binary as BufferSource);
    expect(WebAssembly.Module.imports(module).map(({ name }) => name)).toEqual(names);
    expect(hostImportInventory?.map(({ name, classification }) => [name, classification])).toEqual(
      names.map((name) => [name, "platform-capability"]),
    );
    const { bytes, thrown, status } = await run(module);
    expect({ text: bytes.toString(), thrown, status }).toEqual({
      text: "1\n",
      thrown: undefined,
      status: expectedStatus,
    });
  });

  it.each(["_start", "memory"])("refuses an export of the program named %s", async (name) => {
    const { success, errors } = await compiled(`export function ${name}() { return 1; }`, backend);
    expect(success).toBe(false);
    expect(errors.map(({ message }) => message).join()).toContain(`exports its own \`${name}\``);
  });
});
