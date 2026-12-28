// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10218) Puts QuickJS (`scripts/quickjs/`) into a finished program that gives texts to it. All of the
 * engine goes in, with a memory and a table of its own, and nothing else changes: `engine-abi.ts` says how the two call
 * each other.
 */
import { ByteReader } from "../link/byte-reader.js";
import { copyBody, type IndexMap, type IndexSpace } from "../link/instructions.js";
import { type ImportEntry, type ParsedObject, parseObject } from "../link/reader.js";
import {
  addSignature,
  askedPosition,
  defineFunction,
  openModule,
  position,
  replaceBody,
  signatureAt,
} from "../runtime/platform/host-functions.js";
import { ENGINE, ENGINE_FILE, ENGINE_SERVES } from "../shared/contracts/engine-abi.js";
import type { Instr } from "../wasm/model/instructions.js";
import type { FuncTypeDef } from "../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import { bodyWith, numberAt, valueType } from "./joined-library.js";

/** Whether `program` gives texts to the engine. */
export const asksForEngine = (program: PhysicalModuleStorage): boolean => askedPosition(program, ENGINE) !== undefined;

/** `program`, which is used up, with the engine whose file is `bytes`. It can get no imports afterwards. */
export function withEngine<M extends PhysicalModuleStorage>(program: M, bytes: Uint8Array): M {
  const module = openModule(program);
  const engine = parseObject("QuickJS", bytes);
  const stub = askedPosition(module, ENGINE);
  const functions = addFunctions(module, engine);
  const memory = takeMemory(module, engine);
  const places: Partial<Record<IndexSpace, readonly number[]>> = {
    type: engine.types.map((type) => addSignature(module, signatureOf(type))),
    function: functions,
    global: engine.globals.map(({ type, mutable, init }) => {
      const value: Instr = { op: "i32.const", value: numberAt(init) };
      return module.globals.push({ name: "", type: valueType(type), mutable, init: [value] }) - 1;
    }),
    table: [module.tables.length],
    memory: [memory],
  };
  const map: IndexMap = (space, index) => {
    const place = places[space]?.[index];
    if (place === undefined) throw new Error(`QuickJS: there is no ${space} ${index}`);
    return place;
  };
  const own = module.functions.length - engine.code.length;
  for (const [index, code] of engine.code.entries()) {
    const out = bodyWith(code);
    copyBody(new ByteReader(code.body), code.body.length, out, map);
    module.functions[own + index]!.code = out.finish();
  }
  addTableAndData(module, engine, map);
  const { index } = engine.exports.find(({ name }) => name === ENGINE_FILE.export)!;
  replaceBody(module, stub, {
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "local.get", index: 1 },
      { op: "call", funcIdx: functions[index]! },
    ],
  });
  return module;
}

const signatureOf = ({ params, results }: ParsedObject["types"][number]): Pick<FuncTypeDef, "params" | "results"> => ({
  params: params.map(valueType),
  results: results.map(valueType),
});

/** Adds functions for all that the engine imports and defines, the latter still empty. Answers where each is. */
function addFunctions(module: PhysicalModuleStorage, { imports, functions, types }: ParsedObject): number[] {
  const add = (name: string, type: number, body: Instr[]): number =>
    physicalFunctionIndex(module, defineFunction(module, name, signatureOf(types[type]!), { locals: [], body }));
  return [
    ...imports.map((entry) => add(entry.name, entry.typeIdx!, answerFor(module, entry))),
    ...functions.map(({ typeIdx }, index) => add(`quickjs:${index}`, typeIdx, [])),
  ];
}

/** The program answers the engine's requests. C's library also writes to files, which the engine never does. */
function answerFor(module: PhysicalModuleStorage, { module: from, name }: ImportEntry): Instr[] {
  if (from !== ENGINE_FILE.import.module) return [{ op: "unreachable" }];
  const at = position(module.functions, ENGINE_SERVES);
  if (at === undefined) throw new Error(`the program has no ${ENGINE_SERVES}`);
  const { results } = signatureAt(module, module.functions[at]!.typeIdx);
  return [{ op: "call", funcIdx: module.imports.length + at }, ...results.map((): Instr => ({ op: "drop" }))];
}

/**
 * Adds the engine's memory and answers its index. A program with garbage collected objects has a memory only for what it
 * tells its WASI host, in the first page, which the engine leaves free (build.sh): there the two are one, since Node's
 * WASI ends the process for a module with a second memory.
 */
function takeMemory(module: PhysicalModuleStorage, { memories }: ParsedObject): number {
  const hasObjects = module.types.some(({ kind }) => kind !== "func");
  module.memories = hasObjects ? memories : [...module.memories, ...memories];
  return module.memories.length - 1;
}

function addTableAndData(module: PhysicalModuleStorage, engine: ParsedObject, map: IndexMap): void {
  const [table, memory] = [map("table", 0), map("memory", 0)];
  const [{ min, max }] = engine.tables as [ParsedObject["tables"][number]];
  module.tables = [...module.tables, { elementType: "funcref", min, max }];
  module.elements = [
    ...module.elements,
    ...engine.elements.map(({ offsetExpr, funcIndices }) => ({
      tableIdx: table,
      offset: [{ op: "i32.const" as const, value: numberAt(offsetExpr!) }],
      funcIndices: funcIndices.map((index) => map("function", index)),
    })),
  ];
  module.dataSegments = [
    ...module.dataSegments,
    ...engine.data.map(({ target, bytes }) => ({ offset: numberAt(target!.offsetExpr), bytes, memory })),
  ];
}
