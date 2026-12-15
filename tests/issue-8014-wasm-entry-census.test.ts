// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8014 — the call census tool, slice 1 of #7986: soundness rows 1-4 of the plan on modules built here from
// the text format, the family table on the committed census of main 9f759c8dd0, the command line's TSV,
// and the size limits of the new files.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import binaryen from "binaryen";
import { describe, expect, it } from "vitest";
import { collectFunctionSizes } from "../scripts/check-func-budget.mjs";
import { countEntries } from "../scripts/wasm-census/count.mjs";
import { familyOf, summarize } from "../scripts/wasm-census/families.mjs";
import { instrumentEntries } from "../scripts/wasm-census/instrument.mjs";
import { REPO_ROOT } from "./helpers/repo-paths.js";

type Exports = Record<string, () => number> & { __census_memory: WebAssembly.Memory };

binaryen.setDebugInfo(true);

/** The binary of a module in the text format, with every feature and the name section. */
function wasm(text: string): Uint8Array {
  const module = binaryen.parseText(text);
  module.setFeatures(binaryen.Features.All);
  const binary = module.emitBinary();
  module.dispose();
  return binary;
}

const exportsOf = (binary: Uint8Array) =>
  new WebAssembly.Instance(new WebAssembly.Module(binary), {}).exports as unknown as Exports;
const entered = (entries: Array<{ name: string; entries: number }>) =>
  Object.fromEntries(entries.filter((f) => f.entries > 0).map((f) => [f.name, f.entries]));

// leaf 10 times, twice 5, never 0, run 1; a table, a tag and GC locals around the added memory.
const KNOWN_CALLS = `(module
  (type $box (struct (field (mut i32))))
  (table $table 2 funcref)
  (elem (table $table) (i32.const 0) func $leaf $twice)
  (tag $stop (param i32))
  (global $total (mut i32) (i32.const 0))
  (func $leaf (export "leaf") (result i32)
    (global.set $total (i32.add (global.get $total) (i32.const 1)))
    (global.get $total))
  (func $twice (result i32) (local $box (ref null $box)) (local $any anyref) (local $fn (ref func)) (local $w i64)
    (local.set $box (struct.new $box (call $leaf)))
    (i32.add (struct.get $box 0 (local.get $box)) (call_indirect $table (result i32) (i32.const 0))))
  (func $never (result i32) (throw $stop (i32.const 1)))
  (func $run (export "run") (result i32) (local $i i32)
    (global.set $total (i32.const 0))
    (loop $again
      (drop (call_indirect $table (result i32) (i32.const 1)))
      (br_if $again (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (i32.const 5))))
    (global.get $total)))`;

describe("#8014 instrumentEntries", () => {
  it("counts the known calls and leaves the result and every function index as they were", () => {
    const original = wasm(KNOWN_CALLS);
    const { binary, functions } = instrumentEntries(original);
    expect(WebAssembly.validate(binary)).toBe(true);
    const [plain, counted] = [exportsOf(original), exportsOf(binary)];
    expect(counted.run()).toBe(plain.run());
    expect([counted.run.name, counted.leaf.name]).toEqual([plain.run.name, plain.leaf.name]);
    expect(functions).toEqual(["leaf", "twice", "never", "run"].map((name, index) => ({ index, name })));
    expect(countEntries(original, { run: "run", expect: 10 }).map((f) => f.entries)).toEqual([10, 5, 0, 1]);
  });

  it.each([
    [8192, 1],
    [8193, 2],
  ])("gives %i functions %i page(s) of counters", (count, pages) => {
    const callees = Array.from({ length: count - 1 }, (_, i) => `(func $f${i})`).join("\n");
    const module = wasm(`(module (func $run (export "run") (call $f${count - 2})) ${callees})`);
    expect(exportsOf(instrumentEntries(module).binary).__census_memory.buffer.byteLength).toBe(pages * 65536);
    expect(countEntries(module, { run: "run" }).at(-1)).toEqual({
      index: count - 1,
      name: `f${count - 2}`,
      entries: 1,
    });
  });

  const RUN = `(func $run (export "run") (result i32) (i32.const 1))`;
  it.each([
    ["an import", `(module (import "env" "f" (func $f)) ${RUN})`, /it has imports/],
    ["a memory", `(module (memory 1) ${RUN})`, /it already has a memory/],
    [
      "its own export name",
      `(module (func $run (export "run") (export "__census_memory")))`,
      /exports __census_memory/,
    ],
    // An active segment needs a memory, so it is never the only reason; the refusal lists every reason.
    ["an active data segment", `(module (memory 1) (data (i32.const 0) "x") ${RUN})`, /memory 0; an active data/],
    ["a local it cannot decode", `(module (func $run (local $s stringref)))`, /function 0 declares a local of a type/],
  ])("refuses a module with %s", (_, text, reason) => {
    expect(() => instrumentEntries(wasm(text))).toThrow(reason);
  });

  it("refuses a custom section that addresses code by offset", () => {
    const name = Buffer.from("metadata.code.branch_hint");
    const binary = Buffer.concat([wasm(`(module ${RUN})`), Uint8Array.of(0, name.length + 1, name.length), name]);
    expect(() => instrumentEntries(binary)).toThrow(/metadata\.code\.\* addresses code by offset/);
  });

  it("keeps passive data segments and the data count section", () => {
    const original = wasm(`(module (type $bytes (array i8)) (data $abc "abc")
      (func $run (export "run") (result i32)
        (array.get_u $bytes (array.new_data $bytes $abc (i32.const 0) (i32.const 3)) (i32.const 2))))`);
    const { binary } = instrumentEntries(original);
    expect(WebAssembly.validate(binary)).toBe(true);
    expect(exportsOf(binary).run()).toBe(99);
  });
});

const CALLS = `(module
  (global $ready (mut i32) (i32.const 0))
  (global $base (mut i32) (i32.const 0))
  (global $cold (mut i32) (i32.const 4))
  (global $calls (mut i32) (i32.const 0))
  (func $setup (global.set $ready (i32.const 1)))
  (func $leaf (result i32) (i32.const 1))
  (func $init (export "init") (global.set $base (i32.const 7)))
  (func $lazy (export "lazy") (result i32)
    (if (i32.eqz (global.get $ready)) (then (call $setup)))
    (i32.add (global.get $base) (call $leaf)))
  (func $slow (export "slow") (result i32)
    (if (global.get $cold) (then (global.set $cold (i32.sub (global.get $cold) (i32.const 1))) (call $setup)))
    (call $leaf))
  (func $varying (export "varying") (result i32) (local $i i32)
    (global.set $calls (i32.add (global.get $calls) (i32.const 1)))
    (loop $again
      (drop (call $leaf))
      (br_if $again (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (global.get $calls))))
    (i32.const 0))
  (func $folded (export "folded") (result i32) (i32.const 42)))`;

describe("#8014 countEntries", () => {
  const module = wasm(CALLS);

  it("calls init once and counts a lazily initialised export warm", () => {
    expect(entered(countEntries(module, { init: "init", run: "lazy", expect: 8 }))).toEqual({ leaf: 1, lazy: 1 });
  });

  it("checks every call's result against expect", () => {
    expect(() => countEntries(module, { run: "lazy", expect: 8 })).toThrow(/lazy\(\) returned 1, expected 8/);
  });

  it.each([
    ["slow", "setup"],
    ["varying", "leaf"],
  ])("refuses %s, whose measured calls disagree on %s", (run, callee) => {
    const differs = new RegExp(`measured call 2 of ${run} enters function \\d+ \\(${callee}\\)`);
    expect(() => countEntries(module, { run })).toThrow(differs);
  });

  it("refuses an export whose work was folded away", () => {
    expect(() => countEntries(module, { run: "folded" })).toThrow(/folded enters no function besides itself/);
  });
});

describe("#8014 families and the command line", () => {
  it("classifies every entered function of the census of main 9f759c8dd0", () => {
    const tsv = readFileSync(join(REPO_ROOT, "tests/fixtures/prepared-benchmark/census-9f759c8dd0.tsv"), "utf8");
    const rows = tsv
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"))
      .slice(1)
      .map((line) => line.split("\t"))
      .map(([index, name, entries]) => ({ index: Number(index), name, entries: Number(entries) }));
    expect(rows).toHaveLength(598);
    expect(rows.filter((f) => familyOf(f.name) === "unclassified")).toEqual([]);
    expect(summarize(rows).find((r) => r.family === "program")).toMatchObject({ functions: 218, entries: 936_064 });
  });

  it("prints the rows a committed census compares with after grep -v '^#'", () => {
    const dir = mkdtempSync(join(tmpdir(), "issue-8014-"));
    writeFileSync(join(dir, "calls.wasm"), wasm(KNOWN_CALLS));
    const cli = join(REPO_ROOT, "scripts/wasm-entry-census.mjs");
    const args = [cli, join(dir, "calls.wasm"), "--run", "run", "--expect", "10", "--tsv"];
    const { status, stdout } = spawnSync(process.execPath, args, { encoding: "utf8" });
    rmSync(dir, { recursive: true });
    expect(status).toBe(0);
    const rows = stdout.split("\n").filter((line) => !line.startsWith("#"));
    expect(rows).toEqual(["index\tname\tentries", "0\tleaf\t10", "1\ttwice\t5", "3\trun\t1", ""]);
  });

  it.each([
    "scripts/wasm-census/instrument.mjs",
    "scripts/wasm-census/count.mjs",
    "scripts/wasm-census/families.mjs",
    "scripts/wasm-entry-census.mjs",
    "tests/issue-8014-wasm-entry-census.test.ts",
  ])("%s has at most 200 lines and no function over 60", (file) => {
    const text = readFileSync(join(REPO_ROOT, file), "utf8");
    expect(text.split("\n").length - 1).toBeLessThanOrEqual(200);
    expect([...collectFunctionSizes(text, file)].filter(([, lines]) => lines > 60)).toEqual([]);
  });
});
