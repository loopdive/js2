// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A finished WebAssembly module as one C file: the runtime, the module's resources, its functions, and `main`.

import {
  decodeModule,
  type Initializer,
  type NativeModule,
  NativeUnsupportedError,
  type Signature,
  type ValueType,
} from "./decode-module.js";
import { C_TYPES, functionReference, functionToC, type ModuleNames, number, zero } from "./function-to-c.js";
import { RUNTIME_C } from "./runtime-c.js";
import { throwingFunctions } from "./throwing-functions.js";
import { VECTOR_RUNTIME_C } from "./vector-runtime-c.js";
import { wasiImport, WASI_RUNTIME_C } from "./wasi-c.js";

/** C text that `main` runs instead of the module's `_start`. */
export interface ModuleToCOptions {
  readonly main?: (exportName: (name: string) => string) => string;
}

export function moduleToC(bytes: Uint8Array, options: ModuleToCOptions = {}): string {
  const module = decodeModule(bytes);
  const names = moduleNames(module);
  const imported = module.imports.length;
  const functions = module.functions.map((fn, i) => functionToC(names, imported + i, fn));
  const prototypes = functions.map((text) => `${text.slice(0, text.indexOf(" {"))};`);
  const text = [
    RUNTIME_C,
    VECTOR_RUNTIME_C,
    ...exceptions(module),
    ...resultTypes(module, names),
    ...memories(module),
    ...(imported
      ? [WASI_RUNTIME_C, ...module.imports.map((entry, i) => wasiImport(module, entry, names.functionName(i)))]
      : []),
    ...prototypes,
    ...globals(module, names),
    ...tables(module, names),
    ...functions,
    start(module, names, options),
  ];
  return `${text.join("\n")}\n`;
}

function moduleNames(module: NativeModule): ModuleNames {
  const ids = new Map<string, number>();
  const signatures = module.types.map((type) => {
    const key = JSON.stringify(type);
    if (!ids.has(key)) ids.set(key, ids.size + 1);
    return ids.get(key)!;
  });
  const resultType = ({ results }: Signature): string => {
    if (results.length === 0) return "void";
    return results.length === 1 ? C_TYPES[results[0]!] : `results_${results.join("_")}`;
  };
  const functionName = (index: number): string => {
    const name = (module.names.get(index) ?? "").replace(/[^A-Za-z0-9]+/g, "_").slice(0, 60);
    return `fn${index}${name && `_${name}`}`;
  };
  const throwing = throwingFunctions(module);
  const mayThrow = (index: number): boolean => throwing.has(index);
  const throwingSignatures = new Set([...throwing].map((index) => signatures[module.functionTypes[index]!]!));
  return {
    module,
    functionName,
    resultType,
    mayThrow,
    signatureId: (type) => signatures[type]!,
    signatureMayThrow: (type) => throwingSignatures.has(signatures[type]!),
    functionPointer: (type) => {
      const signature = module.types[type]!;
      const params = signature.params.map((param) => C_TYPES[param]).join(", ");
      return `${resultType(signature)} (*)(${params || "void"})`;
    },
    globalRead: (index) => {
      const { type, mutable, init } = module.globals[index]!;
      return !mutable && init.kind === "number" && type !== "v128" ? number(init.type, init.bits) : `g${index}`;
    },
  };
}

function exceptions({ tags, types }: NativeModule): string[] {
  const slots = Math.max(1, ...tags.map((tag) => types[tag]!.params.length));
  return [
    "/* The exception on its way to its handler: tag 0 is none, otherwise the tag's number from 1. */",
    `typedef struct { u32 tag; u64 payload[${slots}]; } exception;`,
    "static exception thrown;",
  ];
}

function resultTypes(module: NativeModule, names: ModuleNames): string[] {
  const several = module.types.filter(({ results }) => results.length > 1);
  return [...new Map(several.map((type) => [names.resultType(type), type.results])).entries()].map(
    ([name, results]) => `typedef struct { ${results.map((type, i) => `${C_TYPES[type]} r${i};`).join(" ")} } ${name};`,
  );
}

const MOST_PAGES = 65536;
function memories({ memories, data }: NativeModule): string[] {
  return [
    ...memories.map(
      ({ min, max }, i) => `static memory memory${i} = {0, ${min}, ${Math.min(max ?? MOST_PAGES, MOST_PAGES)}};`,
    ),
    `static const u32 memory_count = ${memories.length};`,
    `static memory *all_memories[] = {${memories.map((_, i) => `&memory${i}, `).join("")}0};`,
    ...data.flatMap(({ bytes, offset }, i) => [
      `static const u8 data${i}[] = {${bytes.length ? [...bytes].join(",") : "0"}};`,
      `static ${offset ? "const " : ""}u32 data${i}_size = ${bytes.length};`,
    ]),
  ];
}

function globals(module: NativeModule, names: ModuleNames): string[] {
  return module.globals.map(({ type, mutable, init }, i) => {
    const constant = init.kind === "number" ? !/reinterpret/.test(number(init.type, init.bits)) : init.kind === "null";
    // C wants constants here; what it does not accept as one is set by `main`.
    return `static ${C_TYPES[type]} g${i}${constant ? ` = ${initial(names, type, init).replace(/^\((?:v128|function_ref|exception)\)/, "")}` : ""};${mutable ? "" : " /* constant */"}`;
  });
}

function initial(names: ModuleNames, type: ValueType, init: Initializer): string {
  switch (init.kind) {
    case "number":
      return number(init.type, init.bits);
    case "null":
      return zero(type);
    case "function":
      return functionReference(names, init.index);
    case "global":
      return `g${init.index}`;
  }
}

/** An element as a constant initializer. */
function element(names: ModuleNames, init: Initializer): string {
  if (init.kind === "null") return "{0}";
  if (init.kind !== "function") throw new NativeUnsupportedError("a table entry that is not a function");
  return `{(any_function)${names.functionName(init.index)}, ${names.signatureId(names.module.functionTypes[init.index]!)}}`;
}

function tables({ tables, elements }: NativeModule, names: ModuleNames): string[] {
  return tables.flatMap(({ min }, index) => {
    const entries = new Map<number, string>();
    for (const { mode, table, offset, items } of elements) {
      if (mode === "passive") throw new NativeUnsupportedError("a passive element segment");
      if (mode !== "active" || table !== index) continue;
      if (offset?.kind !== "number") throw new NativeUnsupportedError("an element segment at a computed offset");
      const first = Number(offset.bits);
      if (first + items.length > min) throw new NativeUnsupportedError("an element segment outside its table");
      items.forEach((item, i) => entries.set(first + i, element(names, item)));
    }
    const rows = [...entries].sort(([a], [b]) => a - b).map(([at, entry]) => `[${at}] = ${entry}`);
    return [
      `static function_ref table${index}_entries[${Math.max(min, 1)}] = {${rows.length ? `\n  ${rows.join(",\n  ")}\n` : "{0}"}};`,
      `static const table table${index} = {table${index}_entries, ${min}};`,
    ];
  });
}

function start(module: NativeModule, names: ModuleNames, { main }: ModuleToCOptions): string {
  const exported = (name: string): string => {
    const entry = module.exports.find((candidate) => candidate.kind === "func" && candidate.name === name);
    if (!entry) throw new NativeUnsupportedError(`a program without the export ${name}`);
    return names.functionName(entry.index);
  };
  const lines = module.memories.map((_, i) => `memory_reserve(&memory${i});`);
  if (module.memories.length) lines.push("catch_faults();");
  module.globals.forEach(({ type, init }, i) => {
    const c = initial(names, type, init);
    if ((init.kind !== "number" && init.kind !== "null") || /reinterpret/.test(c)) lines.push(`g${i} = ${c};`);
  });
  module.data.forEach(({ memory, offset, bytes }, i) => {
    if (offset)
      lines.push(
        `memory_init(&memory${memory}, ${initial(names, "i32", offset)}, 0, ${bytes.length}, data${i}, ${bytes.length});`,
      );
  });
  if (module.start !== undefined) lines.push(`${names.functionName(module.start)}();`, "uncaught();");
  lines.push(...(main ? [main(exported)] : [`${exported("_start")}();`]), "uncaught();", "return 0;");
  return [
    'COLD void uncaught(void) { if (thrown.tag) trap("uncaught exception"); }',
    "int main(int argc, char **argv) {",
    "  stack_top = (u8 *)__builtin_frame_address(0) + PAGE;",
    ...(module.imports.length
      ? ["  argument_count = argc;", "  arguments = argv;"]
      : ["  (void)argc;", "  (void)argv;"]),
    ...lines.map((line) => `  ${line}`),
    "}",
  ].join("\n");
}
