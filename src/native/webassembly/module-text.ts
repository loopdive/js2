// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The functions of a finished module as LLVM's text, for an object file that holds nothing but them.

import { hostModule } from "../../shared/contracts/system-calls.js";
import { type NativeModule, NativeUnsupportedError } from "../decode-module.js";
import { functionToLlvm, type ModuleNames } from "../function-to-llvm.js";
import { defineFunction, type LlvmFunction } from "../llvm-definitions.js";
import { branchWeights, libraryFor } from "../llvm-library.js";
import { declaration, resultType } from "../signature-text.js";
import { WASI_FUNCTIONS } from "../wasi-c.js";
import { exceptionCells } from "./border.js";
import type { TailCalls } from "./tail-calls.js";
import { ATTRIBUTES, type NamedCell, namedCell, numeric } from "./wasm-machine.js";

/**
 * The text, and the globals that it needs besides the module's own. The text is in pieces of whole lines,
 * because that of a program of 30 MB is longer than a string can be (#11103).
 */
export function moduleText(
  module: NativeModule,
  names: ModuleNames,
  tailCalls: TailCalls,
): { readonly text: readonly string[]; readonly cells: readonly NamedCell[] } {
  refuseUnknown(module);
  const first = module.imports.length;
  // Before the globals, which get their names here.
  const functions = module.functions
    .map((fn, i) => functionToLlvm(names, first + i, fn))
    .map((fn) => defineFunction(fn, keepsSignature(fn) ? "linkonce_odr hidden" : "internal", ATTRIBUTES));
  const cells = [...exceptionCells(module), ...tailCalls.cells()];
  const globals = [
    ...module.globals.map(({ type }, global) => namedCell({ global: names.globals.of(global) }, type)),
    ...cells,
  ];
  const kept = new Set([...keptFunctions(module).map(names.functionName), ...tailCalls.callees()]);
  const text = [
    'target triple = "wasm32-unknown-unknown"',
    ...globals.map(({ symbol, type }) => `module asm ".globaltype ${symbol}, ${type}"`),
    // Nothing calls these inside the module, or something does through the table or under another name.
    `@llvm.used = appending global [${kept.size} x ptr] [${[...kept].map((name) => `ptr ${name}`).join(", ")}], section "llvm.metadata"`,
    ...module.imports.map(({ type }, index) => {
      const signature = module.types[type]!;
      return declaration(names.convention(type), resultType(signature), names.functionName(index), signature);
    }),
    "declare void @llvm.trap() cold noreturn nounwind",
    "define internal void @js2_trap(i32 %reason) alwaysinline cold noreturn nounwind {",
    "  call void @llvm.trap()",
    "  unreachable",
    "}",
    "declare void @llvm.memmove.p0.p0.i32(ptr, ptr, i32, i1)",
    "declare void @llvm.memset.p0.i32(ptr, i8, i32, i1)",
    ...libraryFor(functions),
    ...functions,
    ...tailCalls.text(),
    WIDE_PRODUCT,
    ...branchWeights(2000),
  ];
  return { text: text.map((piece) => `${piece}\n`), cells };
}

/**
 * LLVM drops the result of an `internal` function that no caller reads, even where the function returns by a guaranteed
 * tail call to one whose result is still read. The backend refuses such a call (#10900). LLVM does not change the
 * signature of a function with another linkage.
 */
const keepsSignature = ({ head, body }: LlvmFunction): boolean =>
  body.includes(" musttail call ") && !head.includes(" void @");

/** The functions that something else than a direct call names. */
function keptFunctions({ exports, elements, start }: NativeModule): number[] {
  const kept = new Set<number>(start === undefined ? [] : [start]);
  for (const { kind, index } of exports) if (kind === "func") kept.add(index);
  for (const { items } of elements) for (const item of items) if (item.kind === "function") kept.add(item.index);
  return [...kept];
}

function refuseUnknown({ memories, tables, data, exports, imports, types, functions, globals }: NativeModule): void {
  const refuse = (what: string): never => {
    throw new NativeUnsupportedError(what);
  };
  for (const { params, results } of types) [...params, ...results].forEach(numeric);
  for (const { locals } of functions) locals.forEach(numeric);
  for (const { type } of globals) numeric(type);
  if (memories.length > 1) refuse("more than one memory");
  if (tables.length > 1) refuse("more than one table");
  if (data.some(({ offset }) => !offset)) refuse("a passive data segment");
  // An exception does not leave a function as one here, so whoever calls an entry from outside would miss it.
  if (exports.some(({ kind }) => kind === "table")) refuse("an exported table");
  for (const { module, name } of imports)
    // Another import may throw, and LLVM's code would not see that.
    if (module !== hostModule(name) || !WASI_FUNCTIONS.has(name)) refuse(`the import ${module}.${name}`);
}

/**
 * The product of two numbers of 128 bits. LLVM calls it where it divides by a constant, and expects it from a library.
 */
const WIDE_PRODUCT = `define hidden i128 @__multi3(i128 %a, i128 %b) nounwind {
  %a0 = trunc i128 %a to i64
  %b0 = trunc i128 %b to i64
  %as = lshr i128 %a, 64
  %bs = lshr i128 %b, 64
  %a1 = trunc i128 %as to i64
  %b1 = trunc i128 %bs to i64
  %al = and i64 %a0, 4294967295
  %ah = lshr i64 %a0, 32
  %bl = and i64 %b0, 4294967295
  %bh = lshr i64 %b0, 32
  %ll = mul i64 %al, %bl
  %lh = mul i64 %al, %bh
  %hl = mul i64 %ah, %bl
  %hh = mul i64 %ah, %bh
  %c0 = lshr i64 %ll, 32
  %m0 = add i64 %hl, %c0
  %m0l = and i64 %m0, 4294967295
  %m0h = lshr i64 %m0, 32
  %m1 = add i64 %lh, %m0l
  %m1h = lshr i64 %m1, 32
  %h0 = add i64 %hh, %m0h
  %h1 = add i64 %h0, %m1h
  %x1 = mul i64 %a1, %b0
  %x2 = mul i64 %a0, %b1
  %h2 = add i64 %h1, %x1
  %hi = add i64 %h2, %x2
  %lo = mul i64 %a0, %b0
  %lo128 = zext i64 %lo to i128
  %hi128 = zext i64 %hi to i128
  %hs = shl i128 %hi128, 64
  %r = or i128 %hs, %lo128
  ret i128 %r
}`;
