// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #1886 — bytes made in a loop and written out do not grow the linear memory. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const STDIN_DECL = `declare const process: {
  stdin: { read(b: Uint8Array, off?: number): number };
  stdout: { write(b: Uint8Array): void };
};`;

async function compileWasi(source: string): Promise<Uint8Array> {
  const result = await compile(source, { fileName: "test.ts", target: "wasi" });
  if (!result.success) {
    throw new Error(`compile failed: ${result.errors?.map((e) => e.message).join("; ") ?? "unknown"}`);
  }
  return result.binary;
}

async function runStdinStdoutWithMemory(
  binary: Uint8Array,
  input: Uint8Array,
): Promise<{ stdout: Uint8Array; memoryBytes: number }> {
  const module = await WebAssembly.compile(binary);
  const memRef: { value?: WebAssembly.Memory } = {};
  const out: number[] = [];
  let inPos = 0;

  const mem = () => new Uint8Array(memRef.value!.buffer);
  const view = () => new DataView(memRef.value!.buffer);

  const wasi = {
    fd_read(_fd: number, iovsPtr: number, iovsLen: number, nreadPtr: number): number {
      const dv = view();
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const base = iovsPtr + i * 8;
        const bufPtr = dv.getUint32(base, true);
        const bufLen = dv.getUint32(base + 4, true);
        const n = Math.min(bufLen, input.length - inPos);
        mem().set(input.subarray(inPos, inPos + n), bufPtr);
        inPos += n;
        total += n;
      }
      dv.setUint32(nreadPtr, total, true);
      return 0;
    },
    fd_write(_fd: number, iovsPtr: number, iovsLen: number, nwrittenPtr: number): number {
      const dv = view();
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const base = iovsPtr + i * 8;
        const bufPtr = dv.getUint32(base, true);
        const bufLen = dv.getUint32(base + 4, true);
        for (const b of mem().subarray(bufPtr, bufPtr + bufLen)) out.push(b);
        total += bufLen;
      }
      dv.setUint32(nwrittenPtr, total, true);
      return 0;
    },
    poll_oneoff: () => 0,
    proc_exit(_code: number): void {
      throw new Error("__proc_exit");
    },
  };

  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi });
  const exports = instance.exports as Record<string, unknown>;
  memRef.value = exports.memory as WebAssembly.Memory;
  const entry = exports._start as undefined | (() => void);
  if (!entry) throw new Error("no _start export");
  try {
    entry();
  } catch (e) {
    if (!(e instanceof Error) || e.message !== "__proc_exit") throw e;
  }
  return { stdout: Uint8Array.from(out), memoryBytes: memRef.value!.buffer.byteLength };
}

describe("#1886 Slice C interprocedural linear Uint8Array params", () => {
  it("rewinds loop-local linear allocations instead of growing per iteration", async () => {
    const src = `${STDIN_DECL}
      export function main(): void {
        let i = 0;
        while (i < 12) {
          const buf = new Uint8Array(256 * 1024);
          buf[0] = 65 + i;
          process.stdout.write(buf);
          i = i + 1;
        }
      }`;
    const run = await runStdinStdoutWithMemory(await compileWasi(src), new Uint8Array());
    expect(run.memoryBytes).toBeLessThanOrEqual(10 * 64 * 1024);
    expect(run.stdout.length).toBe(12 * 256 * 1024);
    for (let i = 0; i < 12; i++) {
      expect(run.stdout[i * 256 * 1024]).toBe(65 + i);
      expect(run.stdout[i * 256 * 1024 + 1]).toBe(0);
    }
  }, 120_000);
});
