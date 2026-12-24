// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8014 — the call census tool, slice 1 of #7986: soundness rows 1-4 of the plan on modules built from the text
// format (tests/fixtures/prepared-benchmark/census-*.wat), the family table on the committed census of main
// 9f759c8dd0, the command line's output and exit codes, and the size limits of the new files.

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

const fixture = (name: string) => readFileSync(join(REPO_ROOT, "tests/fixtures/prepared-benchmark", name), "utf8");
const [KNOWN_CALLS, CALLS] = [fixture("census-known-calls.wat"), fixture("census-calls.wat")];
const exportsOf = (binary: Uint8Array) =>
  new WebAssembly.Instance(new WebAssembly.Module(binary), {}).exports as unknown as Exports;
const entered = (entries: Array<{ name: string; entries: number }>) =>
  Object.fromEntries(entries.filter((f) => f.entries > 0).map((f) => [f.name, f.entries]));

/** `binary` with a custom section appended; both of its lengths must fit one LEB byte. */
function withCustom(binary: Uint8Array, name: string, payload: number[]) {
  const section = [name.length, ...Buffer.from(name), ...payload];
  return Buffer.concat([binary, Uint8Array.of(0, section.length, ...section)]);
}

/** The command line's status, stdout and stderr on a module in the text format. */
function cli(text: string, ...args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "issue-8014-"));
  writeFileSync(join(dir, "module.wasm"), wasm(text));
  const script = join(REPO_ROOT, "scripts/wasm-entry-census.mjs");
  const result = spawnSync(process.execPath, [script, join(dir, "module.wasm"), ...args], { encoding: "utf8" });
  rmSync(dir, { recursive: true });
  return result;
}
const rows = (stdout: string) => stdout.split("\n").filter((line) => !line.startsWith("#"));

describe("#8014 instrumentEntries", () => {
  it("counts the known calls and leaves the result and every function index as they were", () => {
    const original = wasm(KNOWN_CALLS);
    const { binary, functions } = instrumentEntries(original);
    const [plain, counted] = [exportsOf(original), exportsOf(binary)];
    expect(counted.run()).toBe(plain.run());
    expect([counted.run.name, counted.leaf.name]).toEqual([plain.run.name, plain.leaf.name]);
    expect(functions).toEqual(["run", "leaf", "twice", "never"].map((name, index) => ({ index, name })));
    expect(countEntries(original, { run: "run", expect: 10 }).map((f) => f.entries)).toEqual([1, 10, 5, 0]);
  });

  it.each([
    [8192, 1],
    [8193, 2],
  ])("gives %i exported functions %i page(s) of counters", (count, pages) => {
    const callees = Array.from({ length: count - 1 }, (_, i) => `(func $f${i} (export "f${i}"))`).join("\n");
    const module = wasm(`(module (func $run (export "run") (call $f${count - 2})) ${callees})`);
    expect(exportsOf(instrumentEntries(module).binary).__census_memory.buffer.byteLength).toBe(pages * 65536);
    const last = countEntries(module, { run: "run" }).at(-1);
    expect(last).toEqual({ index: count - 1, name: `f${count - 2}`, entries: 1 });
  });

  const RUN = `(func $run (export "run") (result i32) (i32.const 1))`;
  it.each([
    ["an import", `(module (import "env" "f" (func $f)) ${RUN})`, /it has imports/],
    ["a memory", `(module (memory 1) ${RUN})`, /it already has a memory/],
    // An active segment needs a memory, and the memory is refused.
    ["an active data segment", `(module (memory 1) (data (i32.const 0) "x") ${RUN})`, /it already has a memory/],
    ["its own export name", `(module (func (export "run") (export "__census_memory")))`, /exports __census_memory/],
    ["a local it cannot decode", `(module (func $run (local $s stringref)))`, /function 0 declares a local of a type/],
    ["a reference it cannot decode", `(module (func $run (local $s (ref string))))`, /cannot decode \(code 0x64\)/],
  ])("refuses a module with %s", (_, text, reason) => {
    expect(() => instrumentEntries(wasm(text))).toThrow(reason);
  });

  it("refuses a custom section that addresses code by offset, and drops branch hints", () => {
    const copy = (kind: string) => instrumentEntries(withCustom(wasm(`(module ${RUN})`), `metadata.code.${kind}`, []));
    expect(() => copy("trace_inst")).toThrow(/metadata\.code\.\* addresses code by offset/);
    expect(copy("branch_hint")).toEqual(instrumentEntries(wasm(`(module ${RUN})`)));
  });

  it("ignores a name the name section gives a function the module does not have", () => {
    const unnamed = wasm(`(module (func (export "run")))`); // its last 7 bytes: an empty name section
    const ghost = withCustom(unnamed.subarray(0, -7), "name", [1, 8, 1, 5, 5, ...Buffer.from("ghost")]);
    expect(instrumentEntries(ghost).functions).toEqual([{ index: 0, name: "" }]);
  });
});

describe("#8014 countEntries", () => {
  const module = wasm(CALLS);

  it("calls init once and counts a lazily initialised export warm", () => {
    expect(entered(countEntries(module, { init: "init", run: "lazy", expect: 8 }))).toEqual({ leaf: 1, lazy: 1 });
  });

  it("keeps a passive data segment and the data count section", () => {
    expect(entered(countEntries(module, { run: "third_byte", expect: 99 }))).toEqual({ leaf: 1, third_byte: 1 });
  });

  it.each([
    ["warming", 1, "returned 0, expected 1"],
    ["lazy", "8", "returned 8, expected '8'"],
    ["negative_zero", 0, "returned -0, expected 0"],
    ["wide", 8, "returned 8n, expected 8"],
    ["throws", undefined, "threw a WebAssembly exception"],
    ["absent", undefined, "is not an exported function"],
  ])("refuses %s, expecting %j: it %s", (run, value, message) => {
    expect(() => countEntries(module, { init: "init", run, expect: value })).toThrow(`census: ${run}() ${message}`);
  });

  it.each([
    ["slow", 5, "setup"],
    ["varying", 2, "leaf"],
    ["alternating", 2, "setup"],
  ])("refuses %s, whose measured call %i differs from the first in %s", (run, call, callee) => {
    const differs = new RegExp(`measured call ${call} of ${run} enters function \\d+ \\(${callee}\\)`);
    expect(() => countEntries(module, { run })).toThrow(differs);
  });

  it("refuses an export that enters no other function, unless the module is optimized", () => {
    expect(() => countEntries(module, { run: "folded" })).toThrow(/folded enters no function besides itself/);
    expect(entered(countEntries(module, { run: "folded", optimized: true }))).toEqual({ folded: 1 });
  });

  it("refuses a module that does not validate, as the added memory could make it valid", () => {
    const stores = wasm(`(module (memory 1) (func $run (export "run") (i64.store (i32.const 0) (i64.const 7))))`);
    const memory = Buffer.from(stores).indexOf(Uint8Array.of(5, 3, 1, 0, 1)); // its memory section
    const cut = wasm(KNOWN_CALLS).subarray(0, -5); // it ends inside the name section
    for (const bytes of [Buffer.concat([stores.subarray(0, memory), stores.subarray(memory + 5)]), cut]) {
      expect(() => countEntries(bytes, { run: "run" })).toThrow(/census: compiling the module threw CompileError/);
    }
  });
});

describe("#8014 families and the command line", () => {
  it("classifies every entered function of the census of main 9f759c8dd0", () => {
    const census = rows(fixture("census-9f759c8dd0.tsv"))
      .slice(1, -1)
      .map((line) => line.split("\t"))
      .map(([index, name, entries]) => ({ index: Number(index), name, entries: Number(entries) }));
    expect(census).toHaveLength(598);
    expect(census.filter((f) => familyOf(f.name) === "unclassified")).toEqual([]);
    expect(summarize(census).find((r) => r.family === "program")).toMatchObject({ functions: 218, entries: 936_064 });
    expect(familyOf("__realm_builtin_caller_491")).toBe("call"); // Binaryen's renamed copy in the O4 module
    expect(familyOf("__realm_builtin:Array.prototype.sort")).toBe("builtin"); // #8455, newer than the census
    expect(familyOf("__construct:1")).toBe("builtin"); // #8585, newer than the census
  });

  it("prints the rows a committed census compares with after grep -v '^#', in index order", () => {
    const { status, stdout } = cli(KNOWN_CALLS, "--run", "run", "--expect", "10", "--tsv");
    expect(status).toBe(0);
    expect(rows(stdout)).toEqual(["index\tname\tentries", "0\trun\t1", "1\tleaf\t10", "2\ttwice\t5", ""]);
  });

  it("writes a backslash, tab, CR or LF in a name as an escape, so a TSV row keeps three columns", () => {
    const name = String.raw`a\\b\tc\rd\ne`; // the text format's quoted names take the same escapes
    const text = `(module (func $"${name}") (func $run (export "run") (call $"${name}")))`;
    const { stdout } = cli(text, "--run", "run", "--tsv");
    expect(rows(stdout)).toEqual(["index\tname\tentries", `0\t${name}\t1`, "1\trun\t1", ""]);
  });

  it("prints entries per family and the top functions in aligned columns by default", () => {
    const { stdout } = cli(KNOWN_CALLS, "--run", "run");
    const header = "     entries     %  functions  family";
    expect(stdout).toContain(`${header}\n          16 100.0          3  program: The program's own functions\n`);
    expect(stdout).toContain("          10  62.5          1  leaf\n");
  });

  it.each(["--run run --bogus", "--run run --expect ten", "--run", ""])("exits 2 with the usage on %j", (line) => {
    const { status, stderr } = cli(KNOWN_CALLS, ...line.split(" ").filter(Boolean));
    expect([status, stderr.includes("usage: wasm-entry-census.mjs")]).toEqual([2, true]);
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
