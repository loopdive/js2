// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9485) A command and its WASI host exchange an array's bytes as one block, on both backends. The library has no other
// way to do it, so a program that answers right has used it.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CompileOptions } from "../src/index.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

vi.setConfig({ testTimeout: 120_000 });

const folder = mkdtempSync(join(tmpdir(), "js2-9485-"));
beforeAll(() => {
  vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const BACKENDS: readonly (readonly [string, CompileOptions])[] = [
  ["WasmGC", { target: "wasi" }],
  ["linear memory", { target: "linear", environment: "wasi" }],
];
/** More than the memory shared with the host holds at once, and every byte. */
const INPUT = Uint8Array.from({ length: 150_001 }, (_, index) => (index * 7 + (index >> 8)) & 255);

describe.each(BACKENDS)("#9485 bytes to and from a WASI host: %s", (_name, how) => {
  const run = (source: string, stdin: string | Uint8Array = "") =>
    runWasiCommand(source, { stdin, compile: how, preopens: { "/data": folder } });

  it("copies the input to a file through one buffer, at any place of it", async () => {
    const source = `import { closeSync, openSync, readSync, writeSync } from "node:fs";
      const whole = new Uint8Array(${INPUT.length + 20}).fill(9);
      let at = 10, count = 0, reads = 0;
      while ((count = readSync(0, whole, at, whole.length - 10 - at, null)) > 0) { at += count; reads++; }
      const file = openSync("/data/copy", "w");
      writeSync(file, whole, 3, 7);
      writeSync(file, whole.subarray(10), 0, at - 10);
      closeSync(file);
      let edges = "";
      for (const index of [0, 9, whole.length - 10, whole.length - 1]) edges += whole[index] + " ";
      process.stdout.write(at + " " + (reads > 1) + " " + edges);`;
    expect((await run(source, INPUT)).out).toBe(`${INPUT.length + 10} true 9 9 9 9 `);
    const copy = readFileSync(join(folder, "copy"));
    expect([...copy.subarray(0, 7)]).toEqual([9, 9, 9, 9, 9, 9, 9]);
    expect(Buffer.compare(copy.subarray(7), INPUT)).toBe(0);
  });

  it("takes the bytes below views of other elements", async () => {
    const source = `import { readSync, writeSync } from "node:fs";
      const words = new Uint32Array(4);
      const count = readSync(0, words.subarray(1, 3));
      const view = new DataView(words.buffer, 5, 4);
      process.stdout.write(count + " " + words[0] + " " + words[1]!.toString(16) + " " + words[3] + " ");
      writeSync(1, view);
      writeSync(1, new Uint8Array(0));
      writeSync(1, words, 4, 2);`;
    expect((await run(source, "ABCDEFGHIJ")).out).toBe("8 0 44434241 0 BCDEAB");
  });

  it("answers an array of just the bytes that were read", async () => {
    const source = `import { readFileSync } from "node:fs";
      const bytes = readFileSync(0) as Uint8Array;
      process.stdout.write(bytes.length + " " + bytes.byteOffset + " " + bytes.buffer.byteLength + " " + bytes[1]);`;
    expect((await run(source, "abc")).out).toBe("3 0 3 98");
  });

  it("touches nothing behind an array whose length the program made up", async () => {
    const source = `import { readSync, writeSync } from "node:fs";
      class Bytes extends Uint8Array { get length() { return 2000; } }
      process.stdout.write(new Bytes([72, 105, 33, 10]));
      const small = new Uint8Array(4);
      const neighbours: Uint8Array[] = [];
      for (let index = 0; index < 20; index++) neighbours.push(new Uint8Array(16));
      const shared = Object.getPrototypeOf(Uint8Array.prototype);
      const own = Object.getOwnPropertyDescriptor(shared, "length");
      Object.defineProperty(shared, "length", { configurable: true, get() { return 3000; } });
      let refused = "";
      try { readSync(0, small); } catch (error) { refused += (error as Error).name; }
      if (own) Object.defineProperty(shared, "length", own);
      let changed = 0;
      for (const each of neighbours) for (let index = 0; index < 16; index++) if (each[index] !== 0) changed++;
      process.stdout.write(refused + " " + changed + "\\n");
      shared.subarray = () => [1, 2];
      writeSync(1, new Uint8Array([79, 75]));`;
    expect((await run(source, INPUT)).out).toBe("Hi!\nRangeError 0\nOK");
  });
});
