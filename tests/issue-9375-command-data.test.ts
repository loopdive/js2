// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { withCustomSection } from "../src/emit/wasm-sections.js";
import { nativeSources } from "../src/native/build-executable.js";
import { commandInputs } from "../src/native/command-data.js";
import { dataConstant } from "../src/native/llvm-definitions.js";
import { nativeObjects } from "../src/native/object-store.js";
import { splitNativeBuilds } from "./helpers/split-native-program.js";
import { assemble } from "./native-helpers.js";

const linux = "x86_64-unknown-linux-gnu";
const program = (first = "A", second = "BC", offset = 0, instruction = 1) =>
  assemble(`(module
    (memory (export "memory") 1)
    (data (i32.const ${offset}) "${first}")
    (data $passive "${second}")
    (data (i32.const 5) "")
    (func (export "_start")
      (memory.init $passive (i32.const 10) (i32.const 0) (i32.const ${instruction}))))`);

it("separates payloads from layout, instructions and trailing custom sections, also in a sliced buffer", async () => {
  const original = await program();
  const padded = Buffer.concat([Buffer.alloc(7), original, Buffer.alloc(13)]);
  const base = commandInputs(padded.subarray(7, 7 + original.length));
  const edits = [await program("X"), await program("A", "YZ"), await program("\\00", "\\ff\\22")];
  for (const edit of edits) {
    const next = commandInputs(edit);
    expect(next.code).toBe(base.code);
    expect(next.data).not.toBe(base.data);
    expect(next.source()).toBe(nativeSources(edit, linux)["data.ll"]);
  }
  const split = commandInputs(await program("AB", "C"));
  expect(split.code).not.toBe(base.code);
  expect(split.data).not.toBe(base.data);
  const changes = [
    await program("A", "BC", 1),
    await program("A", "BC", 0, 2),
    withCustomSection(original, "other program", Uint8Array.of(1, 2)),
  ];
  for (const change of changes) {
    const next = commandInputs(change);
    expect(next.code).not.toBe(base.code);
    expect(next.data).toBe(base.data);
  }
});

it("keeps the active memory index and the distinction between active and passive", async () => {
  const body = await assemble('(module (memory 1) (memory 1) (func (export "_start")))');
  const segment = (...header: number[]) =>
    commandInputs(Uint8Array.from([...body, 11, header.length + 3, 1, ...header, 1, 65]));
  const first = segment(2, 0, 0x41, 0, 11);
  const other = segment(2, 1, 0x41, 0, 11);
  const passive = segment(1);
  expect(first.code).not.toBe(other.code);
  expect(first.code).not.toBe(passive.code);
  expect(first.data).toBe(other.data);
  expect(first.data).toBe(passive.data);
  expect(() => commandInputs(Uint8Array.from([...body, 11, 3, 1, 1, 5]))).toThrow(/truncated data/);
});

it.each(["separate", "embedded", "image"])("keeps updated data in link order with %s payloads", async (layout) => {
  const forceSplit = layout === "embedded" ? splitNativeBuilds() : undefined;
  const folder = mkdtempSync(join(tmpdir(), "js2-plan-"));
  const files = new Map<string, Uint8Array>();
  const store = {
    read: (key: string) => files.get(key),
    write: (key: string, value: Uint8Array) => files.set(key, value),
  };
  const system = layout === "image" ? "arm64-apple-darwin" : linux;
  const options = { folder, store, system, compiler: "clang", invocation: system, flags: [] };
  const build = (binary: Uint8Array) => {
    let translations = 0;
    const plan = nativeObjects(options, binary, () => {
      translations++;
      return nativeSources(binary, system);
    });
    const writes = plan.pending.map((task) => {
      // Keep the entire LLVM input in place of its object to compare every byte and the link order.
      const source = task.args.at(-3)!;
      writeFileSync(task.args.at(-1)!, readFileSync(source));
      task.save();
      return basename(source);
    });
    const linked = plan
      .inputs("runtime")
      .slice(0, -1)
      .map((path) => readFileSync(path, "utf8"));
    const expected = nativeSources(binary, system);
    expect(linked).toEqual(
      Object.entries(expected)
        .filter(([name]) => name.endsWith(".ll"))
        .map(([, text]) => text),
    );
    return { translations, writes };
  };
  try {
    const input = (byte: string, offset = 0) =>
      layout === "image"
        ? assemble(`(module (memory (export "memory") 17)
          (data (i32.const ${offset}) "${byte.repeat(1 << 20)}") (func (export "_start")))`)
        : program(byte, byte === "A" ? "BC" : "YZ", offset);
    const first = await input("A");
    const edited = await input("X");
    if (forceSplit) {
      expect(build(first).writes.length).toBeGreaterThan(2);
      const next = build(edited);
      expect(next.translations).toBe(1);
      const before = nativeSources(first, system);
      const after = nativeSources(edited, system);
      const changed = Object.keys(after).filter((name) => after[name] !== before[name]);
      expect(changed.length).toBeGreaterThan(0);
      expect(next.writes).toEqual(changed);
      expect(build(first).writes).toEqual([]);
      return;
    }
    expect(build(first)).toEqual({ translations: 1, writes: ["program.ll", "data.ll"] });
    expect(build(edited)).toEqual({ translations: 0, writes: ["data.ll"] });
    expect(build(first)).toEqual({ translations: 0, writes: [] });
    for (const [key, bytes] of files) if (key.includes(":data.ll:")) bytes.fill(0);
    expect(build(edited)).toEqual({ translations: 0, writes: ["data.ll"] });
    for (const key of files.keys()) if (key.includes(":program.ll:")) files.delete(key);
    expect(build(edited)).toEqual({ translations: 1, writes: ["program.ll"] });
    expect(build(await input("X", 7))).toEqual({ translations: 1, writes: ["program.ll"] });
  } finally {
    forceSplit?.mockRestore();
    rmSync(folder, { recursive: true, force: true });
  }
});

it("emits the exact LLVM escape for every possible byte and an empty segment", () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  const expected = [...bytes].map((byte) => "\\" + byte.toString(16).padStart(2, "0")).join("");
  expect(dataConstant(bytes, 2).value).toBe(`c"${expected}"`);
  expect(dataConstant(new Uint8Array(), 3).value).toBe('c""');
});
