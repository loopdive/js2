// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { reserveNativeRegExpLiteralResources } from "../src/backend/wasmgc/resources/native-regexp-literals.js";
import { reserveNativeStaticRegExpVm } from "../src/backend/wasmgc/resources/native-regexp-vm.js";
import { emitBinary } from "../src/emit/binary.js";
import { forEachInstrDeep } from "../src/ir/core/nodes.js";
import { subscribePreparedIrProgram } from "../src/ir/program-observation.js";
import type { PreparedIrProgram } from "../src/ir/program/prepared-contracts.js";
import {
  assertRegExpLiteralSupport,
  assertVerifiedRegExpLiteralTable,
} from "../src/ir/program/regexp-literal-support.js";
import { createEmptyModule } from "../src/ir/types.js";
import { compileRegExpLiteralTable } from "../src/regexp-compiler/literal-table.js";
import {
  RE_FIELD_CLASS_TABLE,
  RE_FIELD_NGROUPS,
  RE_FIELD_NSCRATCH,
  RE_FIELD_PROG,
} from "../src/runtime/wasmgc/values/regexp-carrier-layouts.js";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";

function int(value: number): Instr {
  return { op: "i32.const", value };
}

function array(typeIdx: number, values: readonly number[]): Instr[] {
  return [...values.map(int), { op: "array.new_fixed", typeIdx, length: values.length }];
}

it("runs statically compiled RegExp programs through ledger-owned WasmGC search", () => {
  const cases = [
    { pattern: "(ab|a)[0-9]+", flags: "i", subject: "xAB12z", span: [1, 5] },
    { pattern: "(a|bc)\\1", flags: "", subject: "zbcbcx", span: [1, 5] },
    { pattern: "(?=abc)ab", flags: "", subject: "zabcd", span: [1, 3] },
    { pattern: "^a+$", flags: "", subject: "zaaa", span: null },
    { pattern: "", flags: "", subject: "", span: [0, 0] },
    {
      pattern: "a",
      flags: "",
      subject: "xxba",
      offset: 2,
      start: 0,
      sticky: true,
      span: null,
    },
    {
      pattern: "a",
      flags: "",
      subject: "xxba",
      offset: 2,
      start: 1,
      sticky: true,
      span: [1, 2],
    },
  ];
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module);
  const stringData = tx.reserveType("utf16", {
    kind: "array",
    name: "utf16",
    element: { kind: "i16" },
    mutable: true,
  });
  const vm = reserveNativeStaticRegExpVm(tx, "regexp", stringData);
  const sourceType = tx.reserveType("regex-source", {
    kind: "struct",
    name: "regex-source",
    fields: [
      {
        name: "text",
        type: { kind: "ref", typeIdx: stringData.typeIndex },
        mutable: false,
      },
    ],
  });
  const plan = compileRegExpLiteralTable(cases);
  if (plan.kind !== "compiled") throw new Error(plan.detail);
  expect(plan.selectors).toEqual([0, 1, 2, 3, 4, 5, 5]);
  const programs = plan.rows.map((row) => row.program);
  const literals = reserveNativeRegExpLiteralResources(tx, "regexp-literals", vm.words, sourceType, programs);
  const probes = cases.map((_, index) =>
    tx.reserveFunction("p" + index, "p" + index, {
      params: [],
      results: [{ kind: "i32" }],
    }),
  );
  tx.freezeReservations();
  vm.fill([{ op: "unreachable" }]);
  literals.fill((source) => [
    ...array(
      stringData.typeIndex,
      Array.from({ length: source.length }, (_, i) => source.charCodeAt(i)),
    ),
    { op: "struct.new", typeIdx: sourceType.typeIndex },
  ]);
  const carrier = literals.carrier.typeIndex;
  const field = (fieldIdx: number): Instr[] => [
    { op: "local.get", index: 1 },
    { op: "struct.get", typeIdx: carrier, fieldIdx },
  ];
  cases.forEach(({ subject, offset = 0, start = 0, sticky = false }, index) => {
    const words = vm.words.typeIndex;
    const text = Array.from({ length: subject.length }, (_, i) => subject.charCodeAt(i));
    const probe = probes[index]!;
    tx.fillFunction(probe, {
      locals: [
        { name: "captures", type: { kind: "ref", typeIdx: words } },
        { name: "regexp", type: { kind: "ref", typeIdx: carrier } },
        { name: "slots", type: { kind: "i32" } },
      ],
      body: [
        int(plan.selectors[index]!),
        { op: "call", funcIdx: literals.matcher.handle },
        { op: "local.set", index: 1 },
        int(-1),
        ...field(RE_FIELD_NGROUPS),
        int(2),
        { op: "i32.mul" },
        ...field(RE_FIELD_NSCRATCH),
        { op: "i32.add" },
        { op: "local.tee", index: 2 },
        { op: "array.new", typeIdx: words },
        { op: "local.set", index: 0 },
        ...field(RE_FIELD_PROG),
        ...field(RE_FIELD_CLASS_TABLE),
        { op: "local.get", index: 2 },
        ...array(stringData.typeIndex, text),
        int(offset),
        int(text.length - offset),
        int(start),
        int(sticky ? 1 : 0),
        { op: "local.get", index: 0 },
        { op: "call", funcIdx: vm.search.handle },
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "i32" } },
          then: [
            { op: "local.get", index: 0 },
            int(0),
            { op: "array.get", typeIdx: words },
            int(16),
            { op: "i32.shl" },
            { op: "local.get", index: 0 },
            int(1),
            { op: "array.get", typeIdx: words },
            { op: "i32.or" },
          ],
          else: [int(-1)],
        },
      ],
    });
    tx.defineExport("export:" + index, "p" + index, probe);
  });
  tx.defineExport("export:matcher", "matcher", literals.matcher);
  tx.seal();

  const wasm = new WebAssembly.Module(new Uint8Array(emitBinary(module)));
  expect(WebAssembly.Module.imports(wasm)).toEqual([]);
  const { exports } = new WebAssembly.Instance(wasm);
  const create = exports.matcher as (index: number) => object;
  const first = create(0);
  const second = create(0);
  expect(first === second).toBe(false);
  expect(() => create(plan.rows.length)).toThrow(WebAssembly.RuntimeError);
  cases.forEach(({ span }, index) => {
    const probe = exports["p" + index] as () => number;
    const expected = span === null ? -1 : (span[0]! << 16) | span[1]!;
    expect(probe()).toBe(expected);
    expect(probe()).toBe(expected);
  });
});

it.each([
  ["discarded duplicate literals", "/abc/; /abc/; return 42;"],
  ["direct test", 'return /[A-Z]+/i.test("abc") && !/abc/.test("xyz") ? 42 : -1;'],
  [
    "bound global test with live lastIndex",
    'const re = /abc/g; return re.lastIndex === 0 && re.test("xabc") && re.lastIndex === 4 && !re.test("abc") && re.lastIndex === 0 ? 42 : -1;',
  ],
])("runs %s on the strict Prepared source path without imports", async (_label, body) => {
  const result = await compile(
    `export function test(): number { ${body} }`,
    {
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      target: "standalone",
      fileName: "regexp.ts",
      sourceMap: false,
      optimize: false,
      emitWat: false,
      skipSemanticDiagnostics: true,
    },
    undefined,
    "refuse",
  );
  expect(result.errors).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  const wasm = new WebAssembly.Module(new Uint8Array(result.binary));
  expect(WebAssembly.Module.imports(wasm)).toEqual([]);
  const test = new WebAssembly.Instance(wasm).exports.test as () => number;
  expect(test()).toBe(42);
});

it("preserves the owned refusal when live RegExp code has no surviving literal", async () => {
  const result = await compile(
    'function mk(w){ return new RegExp(w.replace(/ /g, "|")); } var out = "" + mk("a b").test("a");',
    {
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      target: "standalone",
      fileName: "regexp.js",
      sourceMap: false,
      optimize: false,
      emitWat: true,
      scriptGoal: true,
      allowJs: true,
      deferTopLevelInit: true,
      skipSemanticDiagnostics: true,
    },
  );
  expect(result.errors).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  // (#7699) `new RegExp(…)` lowers; the call of `replace` (#7700) is what still makes `mk` the abort body.
  expect(requiredPreparedAbortBodies(result)).toEqual([
    expect.objectContaining({ name: "mk", code: "type-resolution-unsupported" }),
  ]);
  expect(result.wat).toContain("(func $__regexp_create_matcher");
  expect(result.wat).not.toContain("(global $__regexp_prog_");
  const wasm = new WebAssembly.Module(new Uint8Array(result.binary));
  expect(WebAssembly.Module.imports(wasm)).toEqual([]);
  const initialize = new WebAssembly.Instance(wasm).exports.__module_init as () => void;
  expect(() => initialize()).toThrow(WebAssembly.RuntimeError);
});

it.each([
  ["returned literal", "function k() { var r = /a/; return r; } k();", 0],
  ["discarded literal", "function k() { /a/; return 1; } k();", 0],
  [
    "with native radix formatting",
    'function k() { /a/; return 1; } function f(){ if (new Number(255).toString(16) !== "ff") throw 10; } k(); f();',
    1,
  ],
])("validates inlined RegExp selectors for a %s", async (_label, source, formatterCount) => {
  let prepared: PreparedIrProgram | undefined;
  const unsubscribe = subscribePreparedIrProgram(({ phase, program }) => {
    if (phase === "prepared") prepared = program;
  });
  const result = await compile(
    source,
    {
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      target: "standalone",
      fileName: "regexp.js",
      sourceMap: false,
      optimize: false,
      emitWat: false,
      scriptGoal: true,
      allowJs: true,
      deferTopLevelInit: true,
      skipSemanticDiagnostics: true,
    },
    undefined,
    "refuse",
  ).finally(unsubscribe);
  expect(result.errors).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  const program = prepared!;
  const table = program.runtimeSupport?.regexpLiterals;
  expect(table?.selectors).toEqual([0]);
  expect(program.runtimeSupport?.batches).toHaveLength(formatterCount);
  let liveCalls = 0;
  for (const fn of program.ir.functions)
    for (const block of fn.blocks)
      for (const root of block.instrs)
        forEachInstrDeep(root, (instr) => {
          if (
            instr.kind === "call" &&
            instr.target.binding.kind === "intrinsic" &&
            instr.target.binding.symbol === "js.object.create-regexp"
          )
            liveCalls++;
        });
  expect(liveCalls).toBe(2);

  const wasm = new WebAssembly.Module(new Uint8Array(result.binary));
  expect(WebAssembly.Module.imports(wasm)).toEqual([]);
  const initialize = new WebAssembly.Instance(wasm).exports.__module_init as () => void;
  expect(initialize).not.toThrow();

  expect(() => assertRegExpLiteralSupport(program.ir.functions, table!)).toThrow("stale constructor occurrences");
  expect(() => assertRegExpLiteralSupport([], table!, "optimized")).toThrow("stale constructor occurrences");
  expect(() => assertRegExpLiteralSupport(program.ir.functions, { ...table!, rows: [] }, "optimized")).toThrow(
    "selector outside the literal table",
  );
  expect(() => assertVerifiedRegExpLiteralTable({ ...table! })).toThrow("unverified bytecode table");
});

it("allows optimization to remove all constructor uses before the table is issued", () => {
  const table = compileRegExpLiteralTable([{ pattern: "a", flags: "" }]);
  if (table.kind !== "compiled") throw new Error(table.detail);
  expect(() => assertRegExpLiteralSupport([], table, "optimized")).not.toThrow();
  expect(() => assertRegExpLiteralSupport([], table)).toThrow("stale constructor occurrences");
});
