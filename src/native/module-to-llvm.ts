// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A finished WebAssembly module as one LLVM module. `runtime-c.ts` stands beside it: it gives the memories their
// address space, answers system calls, and runs `js2_initialize` and then the entry.

import {
  decodeModule,
  type Initializer,
  type NativeModule,
  NativeUnsupportedError,
  type Signature,
  type ValueType,
} from "./decode-module.js";
import {
  functionReference,
  functionToLlvm,
  LLVM_TYPES,
  type ModuleNames,
  number,
  resultType,
  zero,
} from "./function-to-llvm.js";
import { CodeReader } from "./code-reader.js";
import { skipImmediates } from "./immediates.js";
import { libraryFor, RARELY, trap } from "./llvm-library.js";
import { throwingFunctions } from "./throwing-functions.js";
import { WASI_FUNCTIONS } from "./wasi-c.js";

const MOST_PAGES = 65536;

/** Each of the exported functions `entries` becomes a function `js2_<name>` for C, after `js2_initialize`. */
export function moduleToLlvm(bytes: Uint8Array, entries: readonly string[] = ["_start"]): string {
  const module = decodeModule(bytes);
  const names = moduleNames(module);
  const functions = [
    ...module.imports.map((entry, i) => systemCall(module, names, entry, i)),
    ...module.functions.map((fn, i) => functionToLlvm(names, module.imports.length + i, fn)),
    initialize(module, names),
    ...entries.map((name) => entryPoint(module, names, name)),
  ].join("\n");
  const slots = Math.max(1, ...module.tags.map((tag) => module.types[tag]!.params.length));
  return `${[
    "%function_ref = type { ptr, i32 }",
    "%memory = type { ptr, i32, i32 }",
    "; The exception on its way to its handler: tag 0 is none, otherwise the tag's number from 1.",
    `%exception = type { i32, [${slots} x i64] }`,
    "@thrown = internal global %exception zeroinitializer, align 8",
    ...memories(module),
    ...module.globals.map(
      ({ type, mutable, init }, i) =>
        `@g${i} = internal ${mutable ? "global" : "constant"} ${LLVM_TYPES[type]} ${initial(names, type, init)}`,
    ),
    ...tables(module, names),
    "declare void @js2_trap(i32) cold noreturn nounwind",
    "declare i32 @js2_memory_grow(ptr, i32) nounwind",
    "declare void @llvm.memcpy.p0.p0.i32(ptr, ptr, i32, i1)",
    "declare void @llvm.memmove.p0.p0.i32(ptr, ptr, i32, i1)",
    "declare void @llvm.memset.p0.i32(ptr, i8, i32, i1)",
    ...libraryFor(functions),
    functions,
    '!0 = !{!"branch_weights", i32 1, i32 2000}',
    "!1 = !{}",
    ...aliasScopes(module),
  ].join("\n")}\n`;
}

function moduleNames(module: NativeModule): ModuleNames {
  const ids = new Map<string, number>();
  const signatures = module.types.map((type) => {
    const key = JSON.stringify(type);
    if (!ids.has(key)) ids.set(key, ids.size + 1);
    return ids.get(key)!;
  });
  const throwing = throwingFunctions(module);
  const throwingSignatures = new Set([...throwing].map((index) => signatures[module.functionTypes[index]!]!));
  const changing = changingTailCalls(module, signatures);
  const names: ModuleNames = {
    module,
    convention: (type) => (changing.has(signatures[type]!) ? "tailcc" : "fastcc"),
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
    for (let depth = 0; depth >= 0; ) {
      const op = code.byte();
      if (op === 0x12 || op === 0x13 || op === 0x15) {
        const index = code.u32();
        const callee = signatures[op === 0x12 ? module.functionTypes[index]! : index]!;
        if (op === 0x13) code.u32();
        if (callee !== caller) found.add(caller).add(callee);
        continue;
      }
      if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x1f) depth++;
      else if (op === 0x0b) depth--;
      skipImmediates(code, op);
    }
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
      ...(offset ? [] : [`@data${i}_size = internal global i32 ${bytes.length}`]),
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

function parameters({ params }: Signature): string {
  return params.map((type, i) => `${LLVM_TYPES[type]} %p${i}`).join(", ");
}

function systemCall(
  { types, memories }: NativeModule,
  names: ModuleNames,
  { module, name, type }: NativeModule["imports"][number],
  index: number,
): string {
  if (module !== "wasi_snapshot_preview1" || !WASI_FUNCTIONS.has(name))
    throw new NativeUnsupportedError(`the import ${module}.${name}`);
  if (!memories.length) throw new NativeUnsupportedError("system calls of a program without a memory");
  const signature = types[type]!;
  const result = resultType(signature);
  const passed = ["ptr @memory0", ...signature.params.map((param, i) => `${LLVM_TYPES[param]} %p${i}`)].join(", ");
  const declared = ["ptr", ...signature.params.map((param) => LLVM_TYPES[param])].join(", ");
  const call = `call ${result} @js2_${name}(${passed})`;
  return [
    `declare ${result} @js2_${name}(${declared}) nounwind`,
    `define internal ${names.convention(type)} ${result} ${names.functionName(index)}(${parameters(signature)}) nounwind {`,
    ...(result === "void" ? [`  ${call}`, "  ret void"] : [`  %r = ${call}`, `  ret ${result} %r`]),
    "}",
  ].join("\n");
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

function entryPoint(module: NativeModule, names: ModuleNames, name: string): string {
  const entry = module.exports.find((candidate) => candidate.kind === "func" && candidate.name === name);
  if (!entry) throw new NativeUnsupportedError(`a program without the export ${name}`);
  const type = module.functionTypes[entry.index]!;
  const signature = module.types[type]!;
  const result = resultType(signature);
  const call = `call ${names.convention(type)} ${result} ${names.functionName(entry.index)}(${parameters(signature)})`;
  return [
    `define ${result} @js2_${name}(${parameters(signature)}) nounwind {`,
    `  ${result === "void" ? "" : "%r = "}${call}`,
    ...TEST_THROWN,
    `  ret ${result}${result === "void" ? "" : " %r"}`,
    "}",
  ].join("\n");
}
