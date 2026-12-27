// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #2045 C.7 (successor) — an explicit `offset`/`length` on node:fs `readSync`/`writeSync(fd, buf, { offset, length })`
 * never addresses memory outside the buffer. As in Node, such a range is an error (ERR_OUT_OF_RANGE).
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildWasiPolyfill } from "../src/runtime.js";

async function compileWasi(source: string): Promise<Uint8Array> {
  const result = await compile(source, { fileName: "test.ts", target: "wasi" });
  if (!result.success) {
    throw new Error(`compile failed: ${result.errors?.map((e) => e.message).join("; ") ?? "unknown"}`);
  }
  return result.binary;
}

/**
 * Run a WASI module's `main`/`_start`, mocking fd_read from `stdin` and
 * capturing fd_write bytes. Returns the bytes written to fd 1.
 */
async function runWasi(binary: Uint8Array, stdin: number[] = []): Promise<number[]> {
  const module = await WebAssembly.compile(binary);
  const memRef: { value?: WebAssembly.Memory } = {};
  const out: number[] = [];
  let inPos = 0;
  const dv = () => new DataView(memRef.value!.buffer);
  const memU8 = () => new Uint8Array(memRef.value!.buffer);
  const wasi = {
    fd_read(_fd: number, iovsPtr: number, iovsLen: number, nreadPtr: number): number {
      const d = dv();
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const base = iovsPtr + i * 8;
        const p = d.getUint32(base, true);
        const l = d.getUint32(base + 4, true);
        for (let j = 0; j < l && inPos < stdin.length; j++) {
          memU8()[p + j] = stdin[inPos++]!;
          total++;
        }
      }
      d.setUint32(nreadPtr, total, true);
      return 0;
    },
    fd_write(_fd: number, iovsPtr: number, iovsLen: number, nwrittenPtr: number): number {
      const d = dv();
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const base = iovsPtr + i * 8;
        const p = d.getUint32(base, true);
        const l = d.getUint32(base + 4, true);
        for (const b of memU8().subarray(p, p + l)) out.push(b);
        total += l;
      }
      d.setUint32(nwrittenPtr, total, true);
      return 0;
    },
    proc_exit: () => {
      throw new Error("__proc_exit");
    },
  };
  const instance = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: { ...buildWasiPolyfill(), ...wasi },
  });
  const exports = instance.exports as Record<string, unknown>;
  memRef.value = exports.memory as WebAssembly.Memory;
  const entry = (exports._start ?? exports.main) as undefined | (() => void);
  if (!entry) throw new Error("no main/_start export");
  entry();
  return out;
}

describe("#2045 C.7 — readSync/writeSync explicit offset/length", () => {
  // Node's ERR_OUT_OF_RANGE, which nothing here catches.
  it.each([
    ["writeSync length > bufLen", "writeSync(1, b, { offset: 0, length: 64 });"],
    ["writeSync offset > bufLen", "writeSync(1, b, { offset: 100, length: 4 });"],
    ["writeSync offset + length > bufLen", "writeSync(1, b, { offset: 2, length: 10 });"],
    ["writeSync negative offset", "writeSync(1, b, { offset: -5, length: 2 });"],
    ["writeSync negative length", "writeSync(1, b, { offset: 0, length: -3 });"],
    ["readSync length > bufLen", "readSync(0, b, { offset: 0, length: 100 });"],
    ["readSync offset > bufLen", "readSync(0, b, { offset: 100, length: 4 });"],
  ])("%s ends the program with an error", async (_title, call) => {
    const bin = await compileWasi(`import { readSync, writeSync } from "node:fs";
      export function main(): void {
        const b = new Uint8Array(4);
        ${call}
      }`);
    await expect(runWasi(bin, [1, 2, 3, 4])).rejects.toThrow("__proc_exit");
  });

  // ---- in-range cases ----

  it("writeSync in-range offset+length writes the exact slice", async () => {
    const bin = await compileWasi(`import { writeSync } from "node:fs";
      export function main(): void {
        const b = new Uint8Array(4);
        b[0] = 10; b[1] = 20; b[2] = 30; b[3] = 40;
        writeSync(1, b, { offset: 1, length: 2 });
      }`);
    expect(await runWasi(bin)).toEqual([20, 30]);
  });

  it("writeSync with no options writes the whole buffer (default path unchanged)", async () => {
    const bin = await compileWasi(`import { writeSync } from "node:fs";
      export function main(): void {
        const b = new Uint8Array(3);
        b[0] = 7; b[1] = 8; b[2] = 9;
        writeSync(1, b);
      }`);
    expect(await runWasi(bin)).toEqual([7, 8, 9]);
  });

  it("readSync into an explicit offset places bytes correctly", async () => {
    const bin = await compileWasi(`import { readSync, writeSync } from "node:fs";
      export function main(): void {
        const b = new Uint8Array(6);
        const n = readSync(0, b, { offset: 2, length: 3 });
        writeSync(1, b);
      }`);
    expect(await runWasi(bin, [99, 98, 97])).toEqual([0, 0, 99, 98, 97, 0]);
  });
});
