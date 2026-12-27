// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A finished WebAssembly module as one LLVM module. `runtime-c.ts` stands beside it: it gives the memories their
// address space, answers system calls, and runs `js2_initialize` and then the entry.

import { OP } from "../emit/opcodes.js";
import {
  decodeModule,
  type Initializer,
  type NativeModule,
  NativeUnsupportedError,
  type Signature,
  type ValueType,
} from "./decode-module.js";
import { given, handedVariables, received } from "./handed-arguments.js";
import { functionReference, functionToLlvm, type ModuleNames } from "./function-to-llvm.js";
import { LLVM_TYPES, number, zero } from "./llvm-constants.js";
import type { Machine } from "./machine.js";
import { nativeMachine } from "./native-machine.js";
import { CodeReader } from "./code-reader.js";
import { walk } from "./immediates.js";
import { BRANCH_WEIGHTS, libraryFor, RARELY, trap } from "./llvm-library.js";
import { parameters, resultType } from "./signature-text.js";
import { throwingFunctions } from "./throwing-functions.js";
import { hostModule } from "../shared/contracts/system-calls.js";
import { WASI_FUNCTIONS } from "./wasi-c.js";

const MOST_PAGES = 65536;

/** What C beside the module can call, after `js2_initialize`. */
export interface NativeEntries {
  /** Exported functions, each of which becomes `js2_<name>`. */
  readonly names: readonly string[];
  /** The exported tag whose exceptions C reads from `js2_thrown`. Without it an exception that leaves an entry ends the program. */
  readonly thrown?: string;
}

/** `system` is the one that the clang which reads the text makes programs for, in its own words. */
export function moduleToLlvm(bytes: Uint8Array, entries: NativeEntries = { names: ["_start"] }, system = ""): string {
  const module = decodeModule(bytes);
  const names = moduleNames(module, nativeMachine(system));
  const functions = [
    ...systemCalls(module, names),
    ...module.functions.map((fn, i) => functionToLlvm(names, module.imports.length + i, fn)),
    initialize(module, names),
    ...entries.names.map((name) => entryPoint(module, names, name, entries.thrown === undefined)),
  ].join("\n");
  const slots = Math.max(1, ...module.tags.map((tag) => module.types[tag]!.params.length));
  return `${[
    "%function_ref = type { ptr, i32 }",
    "%memory = type { ptr, i32, i32 }",
    "; The exception on its way to its handler: tag 0 is none, otherwise the tag's number from 1.",
    `%exception = type { i32, [${slots} x i64] }`,
    "@thrown = internal global %exception zeroinitializer, align 8",
    ...(entries.thrown === undefined ? [] : thrownForC(module, entries.thrown)),
    ...memories(module),
    ...module.globals.map(
      ({ type, mutable, init }, i) =>
        `@g${i} = internal ${mutable ? "global" : "constant"} ${LLVM_TYPES[type]} ${initial(names, type, init)}`,
    ),
    ...tables(module, names),
    ...handedVariables(module.types, names.machine.handed),
    "declare void @js2_trap(i32) cold noreturn nounwind",
    "declare i32 @js2_memory_grow(ptr, i32) nounwind",
    "declare void @llvm.memcpy.p0.p0.i32(ptr, ptr, i32, i1)",
    "declare void @llvm.memmove.p0.p0.i32(ptr, ptr, i32, i1)",
    "declare void @llvm.memset.p0.i32(ptr, i8, i32, i1)",
    ...libraryFor(functions),
    functions,
    ...BRANCH_WEIGHTS,
    "!1 = !{}",
    ...aliasScopes(module),
  ].join("\n")}\n`;
}

/** `machine` builds the machine from the module, the ids of its signatures, and those that tail calls change. */
export function moduleNames(
  module: NativeModule,
  machine: (
    module: NativeModule,
    signatureId: (type: number) => number,
    changes: (signature: Signature) => boolean,
  ) => Machine,
): ModuleNames {
  const ids = new Map<string, number>();
  const signatures = module.types.map(({ key }) => {
    if (!ids.has(key)) ids.set(key, ids.size + 1);
    return ids.get(key)!;
  });
  const throwing = throwingFunctions(module);
  const throwingSignatures = new Set([...throwing].map((index) => signatures[module.functionTypes[index]!]!));
  const changing = changingTailCalls(module, signatures);
  const names: ModuleNames = {
    module,
    machine: machine(
      module,
      (type) => signatures[type]!,
      ({ key }) => changing.has(ids.get(key)!),
    ),
    convention: (type) => (changing.has(signatures[type]!) ? names.machine.tailConvention : "fastcc"),
    functionName: (index) => {
      const name = (module.names.get(index) ?? "").replace(/[^A-Za-z0-9]+/g, "_").slice(0, 60);
      return `@fn${index}${name && `_${name}`}`;
    },
    mayThrow: (index) => throwing.has(index),
    signatureId: (type) => signatures[type]!,
    signatureMayThrow: (type) => throwingSignatures.has(signatures[type]!),
    constant: (index) => {
      const { type, mutable, init } = module.globals[index]!;
      return mutable ? undefined : initial(names, type, init);
    },
    aliases: (memory) =>
      module.memories.length < 2 ? "" : `, !alias.scope !${10 + 2 * memory}, !noalias !${11 + 2 * memory}`,
  };
  return names;
}

/**
 * The ids of the signatures between which tail calls change. Only LLVM's convention for tail calls allows that; the
 * usual one, which needs equal signatures, is a little cheaper.
 */
function changingTailCalls(module: NativeModule, signatures: readonly number[]): ReadonlySet<number> {
  const found = new Set<number>();
  for (const { start, type } of module.functions) {
    const code = new CodeReader(module.bytes, start);
    const caller = signatures[type]!;
    walk(code, (op) => {
      if (op !== OP.return_call && op !== OP.return_call_indirect && op !== OP.return_call_ref) return false;
      const index = code.u32();
      const callee = signatures[op === OP.return_call ? module.functionTypes[index]! : index]!;
      if (op === OP.return_call_indirect) code.u32();
      if (callee !== caller) found.add(caller).add(callee);
      return true;
    });
  }
  return found;
}

/** Tells LLVM that a write to one memory changes no other. */
function aliasScopes({ memories }: NativeModule): string[] {
  if (memories.length < 2) return [];
  const scope = (i: number): string => `!${10 + 2 * memories.length + i}`;
  return [
    '!2 = distinct !{!2, !"memories"}',
    ...memories.flatMap((_, i) => [
      `!${10 + 2 * i} = !{${scope(i)}}`,
      `!${11 + 2 * i} = !{${memories.flatMap((_, other) => (other === i ? [] : [scope(other)])).join(", ")}}`,
      `${scope(i)} = distinct !{${scope(i)}, !2, !"memory ${i}"}`,
    ]),
  ];
}

function memories({ memories, data }: NativeModule): string[] {
  return [
    ...memories.map(
      ({ min, max }, i) =>
        `@memory${i} = internal global %memory { ptr null, i32 ${min}, i32 ${Math.min(max ?? MOST_PAGES, MOST_PAGES)} }, align 8`,
    ),
    `@js2_memory_count = constant i32 ${memories.length}`,
    `@js2_memories = constant [${memories.length} x ptr] [${memories.map((_, i) => `ptr @memory${i}`).join(", ")}]`,
    ...data.flatMap(({ bytes, offset }, i) => [
      `@data${i} = internal constant [${bytes.length} x i8] c"${escaped(bytes)}"`,
      // The start uses up a segment with an offset.
      `@data${i}_size = internal global i32 ${offset ? 0 : bytes.length}`,
    ]),
  ];
}
const HEX = Array.from({ length: 256 }, (_, i) => `\\${i.toString(16).toUpperCase().padStart(2, "0")}`);
const escaped = (bytes: Uint8Array): string => Array.from(bytes, (byte) => HEX[byte]).join("");

/** An initial value as a constant. What another global gives is known, because it never changes. */
function initial(names: ModuleNames, type: ValueType, init: Initializer): string {
  switch (init.kind) {
    case "number":
      return number(init.type, init.bits);
    case "null":
      return zero(type);
    case "function":
      return functionReference(names, init.index);
    case "global": {
      const { mutable, init: other } = names.module.globals[init.index]!;
      if (mutable) throw new NativeUnsupportedError("an initial value from a global that changes");
      return initial(names, type, other);
    }
  }
}

function tables({ tables, elements }: NativeModule, names: ModuleNames): string[] {
  return tables.map(({ min }, index) => {
    const entries = Array.from({ length: min }, () => "%function_ref zeroinitializer");
    for (const { mode, table, offset, items } of elements) {
      if (mode === "passive") throw new NativeUnsupportedError("a passive element segment");
      if (mode !== "active" || table !== index) continue;
      if (offset?.kind !== "number") throw new NativeUnsupportedError("an element segment at a computed offset");
      const first = Number(offset.bits);
      if (first + items.length > min) throw new NativeUnsupportedError("an element segment outside its table");
      items.forEach((item, i) => {
        entries[first + i] = `%function_ref ${initial(names, "funcref", item)}`;
      });
    }
    return `@table${index} = internal global [${min} x %function_ref] ${min ? `[\n  ${entries.join(",\n  ")}\n]` : "zeroinitializer"}, align 16`;
  });
}

/** Imports of WASI as functions of the module, which hand on the memory that the module exports. */
function systemCalls(module: NativeModule, names: ModuleNames): string[] {
  const memory = module.exports.find(({ kind, name }) => kind === "memory" && name === "memory")?.index;
  const declared = new Set<string>();
  const functions = module.imports.map(({ module: from, name, type }, index) => {
    const known = from === hostModule(name) ? WASI_FUNCTIONS.get(name) : undefined;
    const signature = module.types[type]!;
    const answers = name === "proc_exit" ? "" : "i32";
    if (!known) throw new NativeUnsupportedError(`the import ${from}.${name}`);
    if (signature.params.join() !== known.join() || signature.results.join() !== answers)
      throw new NativeUnsupportedError(`the import ${from}.${name} with other parameters or results than in WASI`);
    if (memory === undefined) throw new NativeUnsupportedError("system calls without an exported memory");
    const result = resultType(signature);
    declared.add(`declare ${result} @js2_${name}(${["ptr", ...known].join(", ")}) nounwind`);
    const passed = [`ptr @memory${memory}`, ...known.map((param, i) => `${param} %p${i}`)].join(", ");
    const call = `call ${result} @js2_${name}(${passed})`;
    const own = received(signature, names.machine.handed);
    return [
      `define internal ${names.convention(type)} ${result} ${names.functionName(index)}(${own.text}) nounwind {`,
      ...own.lines,
      ...(result === "void" ? [`  ${call}`, "  ret void"] : [`  %r = ${call}`, `  ret ${result} %r`]),
      "}",
    ].join("\n");
  });
  return [...declared, ...functions];
}

const TEST_THROWN = [
  "  %tag = load i32, ptr @thrown",
  "  %thrown = icmp ne i32 %tag, 0",
  `  br i1 %thrown, label %stop, label %go, ${RARELY}`,
  "stop:",
  ...trap("uncaught exception").map((line) => `  ${line}`),
  "go:",
];

/** What WebAssembly does when a module starts: copies the data into the memories and runs the start function. */
function initialize(module: NativeModule, names: ModuleNames): string {
  const copies = module.data.flatMap(({ memory, offset, bytes }, i) => {
    if (!offset) return [];
    const at = BigInt.asUintN(32, BigInt(initial(names, "i32", offset)));
    if (at + BigInt(bytes.length) > BigInt(module.memories[memory]!.min) * 65536n)
      throw new NativeUnsupportedError("a data segment outside its memory");
    return [
      `  %base${i} = load ptr, ptr @memory${memory}`,
      `  %at${i} = getelementptr i8, ptr %base${i}, i64 ${at}`,
      `  call void @llvm.memcpy.p0.p0.i32(ptr %at${i}, ptr @data${i}, i32 ${bytes.length}, i1 false)`,
    ];
  });
  const start =
    module.start === undefined
      ? []
      : [`  call ${names.convention(module.functionTypes[module.start]!)} void ${names.functionName(module.start)}()`];
  return ["define void @js2_initialize() nounwind {", ...copies, ...start, ...TEST_THROWN, "  ret void", "}"].join(
    "\n",
  );
}

/** The exception on its way, and the tag whose exceptions carry a value of the program. */
function thrownForC(module: NativeModule, name: string): string[] {
  const tag = module.exports.find((candidate) => candidate.kind === "tag" && candidate.name === name);
  return [
    "@js2_thrown = alias %exception, ptr @thrown",
    `@js2_thrown_value = constant i32 ${tag ? tag.index + 1 : -1}`,
  ];
}

function entryPoint(module: NativeModule, names: ModuleNames, name: string, stopsOnThrow: boolean): string {
  const entry = module.exports.find((candidate) => candidate.kind === "func" && candidate.name === name);
  if (!entry) throw new NativeUnsupportedError(`a program without the export ${name}`);
  const type = module.functionTypes[entry.index]!;
  const signature = module.types[type]!;
  if (name === "_start" && signature.params.length + signature.results.length > 0)
    throw new NativeUnsupportedError("a _start that takes or returns something");
  const result = resultType(signature);
  const operands = signature.params.map((_, i) => `%p${i}`);
  const own = given(signature, operands, names.machine.handed);
  const call = `call ${names.convention(type)} ${result} ${names.functionName(entry.index)}(${own.text})`;
  return [
    `define ${result} @js2_${name}(${parameters(signature)}) nounwind {`,
    ...own.lines.map((line) => `  ${line}`),
    `  ${result === "void" ? "" : "%r = "}${call}`,
    ...(stopsOnThrow ? TEST_THROWN : []),
    `  ret ${result}${result === "void" ? "" : " %r"}`,
    "}",
  ].join("\n");
}
