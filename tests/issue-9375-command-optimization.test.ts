// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openBuildStore } from "../src/cli-build-store.js";
import { optimizeCommand } from "../src/compiler/command-optimization.js";
import { withCustomSection } from "../src/emit/wasm-sections.js";
import { useBuildStore } from "../src/ir-option/build-store.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { withFakeWasmOpt } from "./helpers/fake-wasm-opt.js";
import { assemble } from "./native-helpers.js";

const checking = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => {
  useBuildStore(undefined);
  setPreparedValidation(checking);
});

const copy = 'fs.copyFileSync(args[0], args[args.indexOf("-o") + 1]);';
const command = (text: string, address = 2) =>
  assemble(`(module
    (memory (export "memory") 1 4)
    (data (i32.const 1) "abcd")
    (data (i32.const 2) "${text}")
    (data (i32.const 65535) "z")
    (func (export "read") (result i32) i32.const ${address} i32.load8_u))`);

function read(binary: Uint8Array, value: number) {
  const { memory, read } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binary))).exports;
  const bytes = new Uint8Array((memory as WebAssembly.Memory).buffer);
  expect(bytes[65535]).toBe(122);
  const load = read as () => number;
  expect(load()).toBe(value);
  bytes.fill(37);
  expect(load()).toBe(37);
}

it("reuses just the unchanged input across processes and rejects damaged entries", async () => {
  await withFakeWasmOpt(copy, async (root) => {
    const commandLine = join(root, "cli.js");
    writeFileSync(commandLine, "compiler");
    const build = async (binary: Uint8Array, count: number, level: 3 | 4 = 3) => {
      const store = openBuildStore(root, { commandLine, usesLibraries: false });
      let runs = 0;
      useBuildStore({
        ...store,
        optimize: (input, options, run) =>
          store.optimize!(input, options, () => {
            runs++;
            return run();
          }),
      });
      const result = await optimizeCommand(binary, { level });
      expect(runs).toBe(count);
      expect(result.optimized).toBe(true);
      expect(result.binary).toEqual(binary);
      return result.binary;
    };
    read(await build(await command("X"), 2), 88);
    read(await build(await command("Y"), 1), 89);
    const changed = await command("Y", 3);
    read(await build(changed, 1), 99);
    await build(changed, 0);
    await build(changed, 2, 4);
    const dir = join(root, "optimized");
    for (const file of readdirSync(dir, { recursive: true, withFileTypes: true }))
      if (file.isFile()) writeFileSync(join(file.parentPath, file.name), new Uint8Array(100));
    await build(changed, 2);
    await build(changed, 0);
  });
});

it("preserves overlapping active data, zeroes and host writes after optimization", async () => {
  for (const text of ["Z", "\\00"]) {
    const input = await command(text);
    const full = await optimizeBinaryAsync(input, { level: 3 });
    const split = await optimizeCommand(input, { level: 3 });
    expect(split.optimized).toBe(full.optimized);
    read(split.binary, text === "Z" ? 90 : 0);
    read(full.binary, text === "Z" ? 90 : 0);
  }
});

it("leaves unsupported memories, active starts, segment operations and custom metadata together", async () => {
  await withFakeWasmOpt(copy, async () => {
    useBuildStore({
      read: () => undefined,
      write: () => {},
      optimize: () => {
        throw new Error("unexpected split");
      },
    });
    const memory = '(memory (export "memory") 1)';
    const data = '(data (i32.const 0) "x")';
    for (const wat of [
      `(memory 1) ${data}`,
      `(memory (export "memory") 1 1 shared) ${data}`,
      `(import "env" "memory" (memory 1)) (export "memory" (memory 0)) ${data}`,
      `${memory} (memory 1) ${data}`,
      `${memory} ${data} (func) (start 0)`,
      `${memory} (data "x")`,
      `${memory} ${data} (func data.drop 0)`,
      `${memory} (data (i32.const 65536) "x")`,
    ]) {
      const input = await assemble(`(module ${wat})`);
      expect((await optimizeCommand(input, {})).binary).toEqual(input);
    }
    const input = await command("X");
    const extra = withCustomSection(input, "unrecognized", new Uint8Array());
    expect((await optimizeCommand(extra, {})).binary).toEqual(extra);
    for (const options of [{ timeoutMs: 2000 }, { preserveNames: true }, { isWholeProgram: true }, { passes: 2 }])
      expect((await optimizeCommand(input, options)).binary).toEqual(input);
  });
});

it("keeps the original command on failure of either optimizer run", async () => {
  const input = await command("K");
  for (const fail of [1, 2]) {
    let calls = 0;
    useBuildStore({
      read: () => undefined,
      write: () => {},
      optimize: async (binary) =>
        ++calls === fail ? { binary, optimized: false, warning: "incomplete" } : { binary, optimized: true },
    });
    const result = await optimizeCommand(input, {});
    expect(result).toEqual({ binary: input, optimized: false, warning: "incomplete" });
    expect(calls).toBe(fail);
  }
});

const literals = (left: string, right: string, address = 32768) =>
  assemble(`(module
    (memory (export "memory") 1)
    (data (i32.const 5) "${left}")
    (data (i32.const ${address}) "${right}")
    (func (export "read") (result i32) i32.const 5 i32.load8_u))`);

function image(binary: Uint8Array) {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binary)));
  return Buffer.from((instance.exports.memory as WebAssembly.Memory).buffer);
}

it("shares the memory layout across disjoint literal edits without changing a shared optimizer answer", async () => {
  const cache = new Map<string, Uint8Array>();
  useBuildStore({
    read: () => undefined,
    write: () => {},
    optimize: async (bytes) => {
      const key = Buffer.from(bytes).toString("base64");
      if (!cache.has(key)) cache.set(key, bytes);
      return { binary: cache.get(key)!, optimized: true };
    },
  });
  const a = await literals("ab\\00c", "abcd");
  const b = await literals("xZ\\00y", "xyxy");
  const original = Uint8Array.from(a);
  for (const input of [a, b, a]) {
    const answer = await optimizeCommand(input, { level: 3 });
    expect(answer.binary).toEqual(input);
    expect(cache.size).toBe(2);
  }
  expect(a).toEqual(original);
  for (const [key, bytes] of cache) expect(Buffer.from(bytes).toString("base64")).toBe(key);
  for (const input of [await literals("abcz", "abcd"), await literals("ab\\00c", "abcd", 32769)]) {
    expect((await optimizeCommand(input, { level: 3 })).binary).toEqual(input);
  }
  expect(cache.size).toBe(4);
});

it("binds by address after splitting a segment around zeroes or combining consecutive segments", async () => {
  const zeros = "\\00".repeat(80);
  const input = await literals("a" + zeros + "b", "c", 87);
  const layout = await assemble(`(module
    (memory (export "memory") 1)
    (data (i32.const 5) "\\01")
    (data (i32.const 86) "\\01\\01"))`);
  let calls = 0;
  useBuildStore({
    read: () => undefined,
    write: () => {},
    optimize: async (bytes) => ({ binary: ++calls === 2 ? layout : bytes, optimized: true }),
  });
  const answer = await optimizeCommand(input, { level: 3 });
  expect(calls).toBe(2);
  expect(answer.binary.length).toBeLessThan(input.length);
  expect(image(answer.binary).equals(image(input))).toBe(true);
});

it("retries the real data if the optimized mask loses, moves or adds a nonzero byte", async () => {
  const input = await literals("x", "y");
  for (const [offset, text] of [
    [32768, ""],
    [32767, "\\01"],
    [32768, "\\01\\01"],
    [32768, "z"],
  ] as const) {
    const wrong = await assemble(`(module
      (memory (export "memory") 1)
      (data (i32.const 5) "\\01")
      (data (i32.const ${offset}) "${text}"))`);
    let calls = 0;
    useBuildStore({
      read: () => undefined,
      write: () => {},
      optimize: async (bytes) => ({ binary: ++calls === 2 ? wrong : bytes, optimized: true }),
    });
    const answer = await optimizeCommand(input, {});
    expect(calls).toBe(3);
    expect(answer.binary).toEqual(input);
  }
});

it("preserves all bytes of an optimized initial memory for zeros, non-ASCII and out-of-order writes", async () => {
  for (const input of [
    await literals("\\ff\\7f\\80", "\\ff", 65535),
    await literals("\\00".repeat(30), "\\00"),
    await literals("abc", "def", 1),
    await literals("abc", "\\00z", 6),
  ]) {
    const result = await optimizeCommand(input, { level: 3 });
    expect(result.optimized).toBe(true);
    expect(image(result.binary).equals(image(input))).toBe(true);
  }
});
