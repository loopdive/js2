// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A finished WebAssembly module as one LLVM module. `runtime-c.ts` stands beside it: it gives the memories their
// address space, answers system calls, and runs `js2_initialize` and then the entry.

import { unitText } from "./repeated-calls.js";
import { GlobalWalks } from "./global-walks.js";
import { LoopReaders } from "./loop-readers.js";
import type { BodyTranslation } from "./command-bodies.js";
import { initializeData } from "./initialize-data.js";
import { OP } from "../emit/opcodes.js";
import {
  decodeModule,
  type Initializer,
  type NativeModule,
  NativeUnsupportedError,
  type Signature,
  type ValueType,
} from "./decode-module.js";
import { given, handedFor, handedVariables, received } from "./handed-arguments.js";
import { functionReference, functionToLlvm, plainCall, type ModuleNames } from "./function-to-llvm.js";
import { LLVM_TYPES, number, zero } from "./llvm-constants.js";
import {
  dataConstant,
  defineFunction,
  defineVariable,
  type LlvmFunction,
  type LlvmVariable,
} from "./llvm-definitions.js";
import type { Machine } from "./machine.js";
import { nativeMachine } from "./native-machine.js";
import { branchWeights, libraryFor, RARELY, trap } from "./llvm-library.js";
import { parameters, resultType } from "./signature-text.js";
import { type StackCheck, stackCheckOf, stackOf } from "./stack-check.js";
import { numberedGlobalNames, StableGlobalNames, stableFunctionNames } from "./stable-names.js";
import { analyzeFunctions, type LinkedCode } from "./throwing-functions.js";
import { hostModule } from "../shared/contracts/system-calls.js";
import { EMBEDDER_RANDOM } from "../shared/contracts/host-random.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "../shared/contracts/host-time.js";
import { SHARED_BYTES, SHARED_BYTES_IMPORT } from "../shared/contracts/shared-bytes.js";
import { THREAD_HOST_IMPORT } from "../shared/contracts/thread-host.js";
import { SHARED_BYTES_PREFIX } from "./shared-bytes-c.js";
import { WASI_FUNCTIONS } from "./wasi-c.js";
import { isWasiSpawn, wasiWorkerEntries, type WasiWorkers } from "./wasi-threads-c.js";

const MOST_PAGES = 65536;

/** What C beside the module can call, after `js2_initialize`. */
export interface NativeEntries {
  /** Exported functions, each of which becomes `js2_<name>`. With shared memory, requesting
   * `wasi_thread_start` gives each native thread one instance. Call `js2_initialize` on each
   * new worker before its first entry. The parent reserves the shared memory once. */
  readonly names: readonly string[];
  /** The exported tag whose exceptions C reads from `js2_thrown`. Without it an exception that leaves an entry ends the program. */
  readonly thrown?: string;
  /** What the names for C begin with in place of `js2_`. */
  readonly prefix?: string;
  /** (#10767) Functions of another module are linked to this one. */
  readonly linked?: LinkedCode;
}

/**
 * `system` is the one that the clang which reads the text makes programs for, in its own words. `library` is the module
 * whose imports are C functions. Explicit scalar libm bindings use the system ABI.
 */
export const moduleToLlvm = (
  bytes: Uint8Array,
  entries: NativeEntries = { names: ["_start"] },
  system = "",
  library?: string,
): string => wholeModule(translateModule(bytes, entries, system, library));

/** One definition for every function and every variable. */
export const wholeModule = ({ functions, variables, start, frame }: TranslatedModule): string =>
  frame([
    ...variables.map((variable) => defineVariable(variable, "internal")),
    ...functions.map((fn) => defineFunction(fn, "internal")),
    ...start,
  ]);

export interface TranslatedModule {
  readonly workers: WasiWorkers | undefined;
  /** Function index in the translated array, which begins with adapters for imports. */
  readonly commandStart?: number;
  readonly functions: readonly LlvmFunction[];
  /** How many adapters these are. */
  readonly imported: number;
  /** Whether an exception can leave the function of that index. */
  mayThrow(index: number): boolean;
  readonly variables: readonly LlvmVariable[];
  /** What C calls and reads. It names functions and variables of the module. */
  readonly start: readonly string[];
  /** A whole LLVM module of these definitions, with what every one of them can name. */
  readonly frame: (definitions: readonly string[]) => string;
}

export function translateModule(
  bytes: Uint8Array,
  requested: NativeEntries,
  system = "",
  library?: string,
  translate?: BodyTranslation,
): TranslatedModule {
  const module = decodeModule(bytes);
  const { entries, workers } = wasiWorkerEntries(module, requested);
  // Thread-local or shared library addresses cannot live in a private constant table.
  const walks = workers || entries.linked || library !== undefined ? undefined : new GlobalWalks();
  const stackCheck = entries.linked || library !== undefined ? undefined : stackCheckOf(module);
  const names = moduleNames(
    module,
    (signatureId, changes) => nativeMachine(module, signatureId, handedFor(system, changes), !!workers),
    entries.linked ? undefined : new LoopReaders(module),
    entries.linked,
    walks,
    stackCheck,
  );
  const prefix = entries.prefix ?? "js2_";
  const host = hostFunctions(module, names, library);
  const slots = Math.max(1, ...module.tags.map((tag) => module.types[tag]!.params.length));
  // Before the globals, which get their names here.
  const translated = translate?.(names, functionToLlvm);
  const functions =
    translated?.functions ?? module.functions.map((fn, i) => functionToLlvm(names, module.imports.length + i, fn));
  return {
    workers,
    commandStart: module.exports.find((item) => item.kind === "func" && item.name === "_start")?.index,
    functions: [...host.functions, ...functions, ...(walks?.functions ?? [])],
    imported: module.imports.length,
    mayThrow: names.mayThrow,
    variables: [...instanceVariables(names, !!workers, system), ...(walks?.tables ?? [])],
    start: [
      ...(entries.thrown === undefined ? [] : thrownForC(module, entries.thrown)),
      `@${prefix}memory_count = constant i32 ${module.memories.length}`,
      `@${prefix}memories = constant [${module.memories.length} x ptr] [${module.memories.map((_, i) => `ptr @memory${i}`).join(", ")}]`,
      initialize(module, names, prefix),
      ...entries.names.map((name) => entryPoint(module, names, name, prefix, entries.thrown === undefined)),
    ],
    frame: (definitions) => {
      const text = unitText(definitions);
      return [
        "%function_ref = type { ptr, i32 }",
        "%memory = type { ptr, i32, i32 }",
        "; The exception on its way to its handler: tag 0 is none, otherwise the tag's number from 1.",
        `%exception = type { i32, [${slots} x i64] }`,
        "declare void @js2_trap(i32) cold noreturn nounwind",
        "declare i32 @js2_memory_grow(ptr, i32) nounwind",
        "declare void @js2_memory_image(ptr, ptr, i64) cold nounwind",
        "declare void @llvm.memcpy.p0.p0.i64(ptr, ptr, i64, i1)",
        "declare void @llvm.memmove.p0.p0.i64(ptr, ptr, i64, i1)",
        "declare void @llvm.memset.p0.i64(ptr, i8, i64, i1)",
        "declare void @llvm.prefetch.p0(ptr, i32, i32, i32)",
        ...host.declarations,
        ...libraryFor([text], translated?.library),
        text,
        // Static hints predict direction. Stronger odds can move frequently used code
        // out of line when several such branches lead to the same block.
        ...branchWeights(16),
        "!1 = !{}",
        ...aliasScopes(module),
        "",
      ].join("\n");
    },
  };
}

/** `machine` builds the machine from the ids of the signatures and from those between which tail calls change. */
export function moduleNames(
  module: NativeModule,
  machine: (signatureId: (type: number) => number, changes: (signature: Signature) => boolean) => Machine,
  readers?: LoopReaders,
  linked?: LinkedCode,
  walks?: GlobalWalks,
  stackCheck?: StackCheck,
): ModuleNames {
  const ids = new Map<string, number>();
  const signatures = module.types.map(({ key }) => {
    if (!ids.has(key)) ids.set(key, ids.size + 1);
    return ids.get(key)!;
  });
  const { throwing, changing, inlineSites } = analyzeFunctions(module, signatures, readers, linked);
  const throwingSignatures = new Set([...throwing].map((index) => signatures[module.functionTypes[index]!]!));
  const functionNames = stableFunctionNames(module);
  const names: ModuleNames = {
    walks,
    stackCheck,
    inlineSites,
    module,
    machine: machine(
      (type) => signatures[type]!,
      ({ key }) => changing.has(ids.get(key)!),
    ),
    convention: (type) => (linked || changing.has(signatures[type]!) ? names.machine.tailConvention : "fastcc"),
    functionName: (index) => functionNames[index]!,
    globals: linked ? numberedGlobalNames : new StableGlobalNames(functionNames),
    mayThrow: (index) => throwing.has(index),
    signatureId: (type) => signatures[type]!,
    signatureMayThrow: (type) => linked !== undefined || throwingSignatures.has(signatures[type]!),
    constant: (index) => {
      const { type, mutable, init } = module.globals[index]!;
      return mutable ? undefined : initial(names, type, init);
    },
    aliases: (memory) =>
      module.memories.length < 2 ? "" : `, !alias.scope !${10 + 2 * memory}, !noalias !${11 + 2 * memory}`,
  };
  return names;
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

/** Each WASI worker has its own instance, including dropped segments and scratch space for calls.
 * Only the shared memory descriptors and immutable initializers belong to the whole process. */
function instanceVariables(names: ModuleNames, threaded: boolean, system: string): LlvmVariable[] {
  const { module } = names;
  const variables: LlvmVariable[] = [
    { name: "@thrown", kind: "global", type: "%exception", value: "zeroinitializer", align: 8 },
    ...memories(module, system),
    ...module.globals.map(({ type, mutable, init }, i): LlvmVariable => {
      const kind = mutable ? "global" : "constant";
      return { name: names.globals.of(i), kind, type: LLVM_TYPES[type], value: initial(names, type, init) };
    }),
    ...tables(module, names),
    ...handedVariables(module.types, names.machine.handed, system),
    ...stackOf(names.stackCheck).variables,
  ];
  if (!threaded) return variables;
  return variables.map((variable) =>
    variable.kind === "global" && variable.type !== "%memory" ? { ...variable, kind: "thread_local global" } : variable,
  );
}

function memories({ memories, data }: NativeModule, system: string): LlvmVariable[] {
  return [
    ...memories.map(
      ({ min, max }, i): LlvmVariable => ({
        name: `@memory${i}`,
        kind: "global",
        type: "%memory",
        value: `{ ptr null, i32 ${min}, i32 ${Math.min(max ?? MOST_PAGES, MOST_PAGES)} }`,
        align: 8,
      }),
    ),
    ...data.flatMap(({ bytes, offset }, i): LlvmVariable[] => [
      dataConstant(bytes, i, system),
      // The start uses up a segment with an offset.
      { name: `@data${i}_size`, kind: "global", type: "i32", value: String(offset ? 0 : bytes.length) },
    ]),
  ];
}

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

function tables({ tables, elements }: NativeModule, names: ModuleNames): LlvmVariable[] {
  return tables.map(({ min }, index): LlvmVariable => {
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
    const value = min ? `[\n  ${entries.join(",\n  ")}\n]` : "zeroinitializer";
    return { name: `@table${index}`, kind: "global", type: `[${min} x %function_ref]`, value, align: 16 };
  });
}

/** A function in C or in LLVM beside the module. */
interface HostFunction {
  readonly symbol: string;
  readonly params: readonly string[];
  readonly results: readonly string[];
  /** Whether it gets the memory that the module exports, in front of its parameters. */
  readonly takesMemory: boolean;
}

function libraryFunction(from: string, name: string, { params, results }: Signature): HostFunction | undefined {
  // Only an explicitly linked, known scalar signature may call the system library.
  if (from === "libm" && results.length)
    return name === "log" ? { symbol: "@log", params: ["f64"], results: ["f64"], takesMemory: false } : undefined;
  return { symbol: `@js2_${from}_${name}`, params, results: [], takesMemory: true };
}

function hostFunction(
  imported: NativeModule["imports"][number],
  signature: Signature,
  library: string | undefined,
): HostFunction | undefined {
  if (isWasiSpawn(imported))
    return { symbol: "@js2_wasi_thread_spawn", params: ["i32"], results: ["i32"], takesMemory: false };
  const { module: from, name } = imported;
  if (from === library) return libraryFunction(from, name, signature);
  if (from === SHARED_BYTES_IMPORT && Object.hasOwn(SHARED_BYTES, name)) {
    const { params, results } = SHARED_BYTES[name as keyof typeof SHARED_BYTES];
    return { symbol: `@${SHARED_BYTES_PREFIX}${name}`, params, results, takesMemory: false };
  }
  if (from === THREAD_HOST_IMPORT)
    return { symbol: "@js2_ask_threads", params: ["f64", "f64", "f64"], results: ["f64"], takesMemory: false };
  for (const service of [EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_RANDOM]) {
    if (from === service.module && name === service.name)
      return { symbol: `@js2_${name}`, params: [], results: ["f64"], takesMemory: false };
  }
  const params = from === hostModule(name) ? WASI_FUNCTIONS.get(name) : undefined;
  return params && { symbol: `@js2_${name}`, params, results: name === "proc_exit" ? [] : ["i32"], takesMemory: true };
}

/** The imports as functions of the module that call those of the host. */
function hostFunctions(
  module: NativeModule,
  names: ModuleNames,
  library: string | undefined,
): { readonly declarations: Iterable<string>; readonly functions: readonly LlvmFunction[] } {
  const memory = module.exports.find(({ kind, name }) => kind === "memory" && name === "memory")?.index;
  const declarations = new Set<string>();
  const functions = module.imports.map((imported, index): LlvmFunction => {
    const { module: from, name, type } = imported;
    const signature = module.types[type]!;
    const host = hostFunction(imported, signature, library);
    if (!host) throw new NativeUnsupportedError(`the import ${from}.${name}`);
    const { symbol, params, takesMemory } = host;
    if (signature.params.join() !== params.join() || signature.results.join() !== host.results.join())
      throw new NativeUnsupportedError(`the import ${from}.${name} with other parameters or results than its host has`);
    if (takesMemory && memory === undefined)
      throw new NativeUnsupportedError("system calls without an exported memory");
    const result = resultType(signature);
    const types = params.map((param) => LLVM_TYPES[param as ValueType]);
    declarations.add(`declare ${result} ${symbol}(${[...(takesMemory ? ["ptr"] : []), ...types].join(", ")}) nounwind`);
    const passed = [...(takesMemory ? [`ptr @memory${memory}`] : []), ...types.map((param, i) => `${param} %p${i}`)];
    const call = `call ${result} ${symbol}(${passed.join(", ")})`;
    const own = received(signature, names.machine.handed);
    return {
      head: `${names.convention(type)} ${result} ${names.functionName(index)}(${own.text})`,
      body: [
        ...own.lines,
        ...(result === "void" ? [`  ${call}`, "  ret void"] : [`  %r = ${call}`, `  ret ${result} %r`]),
      ].join("\n"),
    };
  });
  return { declarations, functions };
}

const TEST_THROWN = [
  "  %tag = load i32, ptr @thrown",
  "  %thrown = icmp ne i32 %tag, 0",
  `  br i1 %thrown, label %stop, label %go, ${RARELY}`,
  "stop:",
  // The runtime may call another function of the program to tell what happened.
  "  store i32 0, ptr @thrown",
  ...trap("uncaught exception").map((line) => `  ${line}`),
  "go:",
];

/** What WebAssembly does when a module starts: copies the data into the memories and runs the start function. */
function initialize(module: NativeModule, names: ModuleNames, prefix: string): string {
  const { declarations, copies } = initializeData(module, (offset) => initial(names, "i32", offset));
  const stack = stackOf(names.stackCheck);
  const start =
    module.start === undefined ? [] : [...stack.enter, `  ${plainCall(names, module.start)}`, ...stack.leave];
  return [
    ...declarations,
    `define void @${prefix}initialize() nounwind {`,
    ...copies,
    ...start,
    ...TEST_THROWN,
    "  ret void",
    "}",
  ].join("\n");
}

/** The exception on its way, and the tag whose exceptions carry a value of the program. */
function thrownForC(module: NativeModule, name: string): string[] {
  const tag = module.exports.find((candidate) => candidate.kind === "tag" && candidate.name === name);
  return [
    "@js2_thrown = alias %exception, ptr @thrown",
    `@js2_thrown_value = constant i32 ${tag ? tag.index + 1 : -1}`,
  ];
}

function entryPoint(
  module: NativeModule,
  names: ModuleNames,
  name: string,
  prefix: string,
  stopsOnThrow: boolean,
): string {
  const entry = module.exports.find((candidate) => candidate.kind === "func" && candidate.name === name);
  if (!entry) throw new NativeUnsupportedError(`a program without the export ${name}`);
  const type = module.functionTypes[entry.index]!;
  const signature = module.types[type]!;
  if (name === "_start" && signature.params.length + signature.results.length > 0)
    throw new NativeUnsupportedError("a _start that takes or returns something");
  const result = resultType(signature);
  const operands = signature.params.map((_, i) => `%p${i}`);
  const own = given(signature, operands, names.machine.handed);
  const stack = stackOf(names.stackCheck);
  const call = `call ${names.convention(type)} ${result} ${names.functionName(entry.index)}(${own.text})`;
  return [
    `define ${result} @${prefix}${name}(${parameters(signature)}) nounwind {`,
    ...own.lines.map((line) => `  ${line}`),
    ...stack.enter,
    `  ${result === "void" ? "" : "%r = "}${call}`,
    ...stack.leave,
    ...(stopsOnThrow ? TEST_THROWN : []),
    `  ret ${result}${result === "void" ? "" : " %r"}`,
    "}",
  ].join("\n");
}
