// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { BRANCH_HINT_SECTION } from "../src/emit/branch-hint-section.js";
import { SECTION } from "../src/emit/opcodes.js";
import { readSections, withCustomSection } from "../src/emit/wasm-sections.js";
import { nativeSources } from "../src/native/build-executable.js";
import { type BodyTranslation, commandBodies } from "../src/native/command-bodies.js";
import { nativeObjects } from "../src/native/object-store.js";
import { assemble } from "./native-helpers.js";

const system = "arm64-apple-darwin";
const padding = "(drop (i32.const 0)) ".repeat(5500);
const program = ({ limit = 12, initial = 0, first = "a", local = "i32", call = "call", effect = "" } = {}) =>
  assemble(`(module
  (memory (export "memory") 1)
  (tag $error)
  (global $limit i32 (i32.const ${limit}))
  (global $a (mut i32) (i32.const ${initial}))
  (global $b (mut i32) (i32.const 2))
  (func (result i32) global.get $limit)
  (func (result i32) global.get $${first})
  (func (result i32) global.get $a global.get $b i32.add)
  (func (result i32) global.get $b)
  (func $target (param i32) ${effect})
  (func $caller (local ${local}) i32.const 3 ${call} $target)
  (func (export "_start") call $caller)
  (func ${padding}))`);

const all = [0, 1, 2, 3, 4, 5, 6, 7];
function compare(binary: Uint8Array, translate: BodyTranslation) {
  const visited: number[] = [];
  const sources = nativeSources(binary, system, undefined, {}, (names, lower) =>
    translate(names, (context, i, fn) => {
      visited.push(i);
      return lower(context, i, fn);
    }),
  );
  expect(sources).toStrictEqual(nativeSources(binary, system));
  return { visited, sources };
}

function builds() {
  let packet: Uint8Array | undefined;
  const translate = commandBodies(
    () => packet,
    (bytes) => {
      packet = bytes;
    },
  );
  return (binary: Uint8Array) => compare(binary, translate).visited;
}

it("checks local declarations and folded constants while rebuilding mutable initializers separately", async () => {
  const build = builds();
  expect(build(await program())).toEqual(all);
  expect(build(await program({ limit: 99 }))).toEqual([0]);
  expect(build(await program({ initial: 42 }))).toEqual([]);
  expect(build(await program({ local: "i64" }))).toEqual([5]);
});

it("replays the order of first global uses and repairs names in otherwise unchanged functions", async () => {
  const build = builds();
  expect(build(await program())).toEqual(all);
  expect(build(await program({ first: "b" }))).toEqual([1, 2, 3]);
  expect(build(await program())).toEqual([]);
});

it("regenerates an unchanged walk when an earlier address table disappears", async () => {
  const build = builds();
  const updates = (id: string) => `(global.set $${id} (call $step (global.get $${id}))) `.repeat(16);
  const binary = (first: string) =>
    assemble(`(module
      (memory (export "memory") 1)
      (global $a (mut i32) (i32.const 5))
      (global $b (mut i32) (i32.const 8))
      (func $step (param i32) (result i32) local.get 0 i32.const 1 i32.add)
      (func $first ${first})
      (func $second ${updates("b")})
      (func (export "_start") call $first call $second)
      (func ${padding}))`);
  const original = await binary(updates("a"));
  expect(build(original)).toEqual([0, 1, 2, 3, 4]);
  expect(build(original)).toEqual([1, 2]);
  expect(build(await binary(""))).toEqual([1, 2]);
});

it.each([{ call: "return_call" }, { effect: "throw $error" }])(
  "invalidates callers when the ABI changes for %o",
  async (change) => {
    const build = builds();
    expect(build(await program())).toEqual(all);
    expect(build(await program(change))).toEqual(all);
  },
);

it("includes custom sections and bypasses small modules without touching the store", async () => {
  const build = builds();
  const original = await program();
  expect(build(original)).toEqual(all);
  expect(build(withCustomSection(original, "other", Uint8Array.of(3)))).toEqual(all);
  const tiny = await assemble('(module (memory 1) (func (export "_start")))');
  const fail = () => {
    throw new Error("unexpected store access");
  };
  compare(tiny, commandBodies(fail, fail));
});

it("keeps the position of branch hints relative to the code section", async () => {
  const binary = await assemble(`(module (memory 1)
    (func (export "_start") i32.const 1 if nop end)
    (func ${padding}))`);
  const { start, content } = readSections(binary, "test").find((section) => section.id === SECTION.code)!;
  const before = withCustomSection(binary.subarray(0, start), BRANCH_HINT_SECTION, Uint8Array.of(1, 0, 1, 3, 1, 1));
  const end = content.byteOffset - binary.byteOffset + content.length;
  const hints = before.subarray(start);
  const build = builds();
  expect(build(Buffer.concat([before, binary.subarray(start)]))).toEqual([0, 1]);
  expect(build(Buffer.concat([binary.subarray(0, end), hints, binary.subarray(end)]))).toEqual([0, 1]);
});

it("restores intrinsic declarations on a fresh module load", async () => {
  const binary = await assemble(`(module (memory 1)
    (func (export "_start") i64.const 3 i64.popcnt drop)
    (func ${padding}))`);
  let packet: Uint8Array | undefined;
  const { sources } = compare(
    binary,
    commandBodies(
      () => undefined,
      (bytes) => {
        packet = bytes;
      },
    ),
  );
  expect(sources["program.ll"]).toContain("declare i64 @llvm.ctpop.i64");
  vi.resetModules();
  const fresh = await import("../src/native/build-executable.js");
  const { commandBodies: restore } = await import("../src/native/command-bodies.js");
  const fail = () => {
    throw new Error("unexpected translation");
  };
  const reuse = restore(() => packet, fail);
  const restored = fresh.nativeSources(binary, system, undefined, {}, (names) => reuse(names, fail));
  expect(restored).toStrictEqual(sources);
});

it("isolates outputs and compiler flags and replaces a damaged record on an object plan miss", async () => {
  const folder = mkdtempSync(join(tmpdir(), "js2-bodies-"));
  const files = new Map<string, Uint8Array>();
  const store = {
    read: (key: string) => files.get(key),
    write: (key: string, value: Uint8Array) => files.set(key, value),
  };
  const build = (binary: Uint8Array, output = "one", flags: string[] = []) => {
    let visited: number[] = [];
    nativeObjects(
      { folder, store, output, compiler: "clang", system, invocation: system, flags },
      binary,
      (translate) => {
        const result = compare(binary, translate);
        visited = result.visited;
        return result.sources;
      },
    );
    return visited;
  };
  try {
    const original = await program();
    const next = await program({ limit: 15 });
    expect(build(original)).toEqual(all);
    expect(build(next)).toEqual([0]);
    const key = [...files.keys()].find((key) => key.startsWith("bodies:"))!;
    files.set(key, files.get(key)!.slice(0, 100));
    expect(build(next)).toEqual(all);
    expect(build(original)).toEqual([0]);
    expect(build(original, "two")).toEqual(all);
    expect(build(original, "one", ["-O3"])).toEqual(all);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
