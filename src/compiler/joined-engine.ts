// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10218) Puts QuickJS (`scripts/quickjs/`) into a finished program that gives texts to it. All of the
 * engine goes in, with a memory and a table of its own, and nothing else changes: `engine-abi.ts` says how the two call
 * each other.
 */
import { addCoreFunction, appendCore } from "./joined-core.js";
import type { IndexMap } from "../link/instructions.js";
import { type ImportEntry, type ParsedObject, parseObject } from "../link/reader.js";
import { askedPosition, openModule, position, replaceBody, signatureAt } from "../runtime/platform/host-functions.js";
import { ENGINE, ENGINE_FILE, ENGINE_SERVES } from "../shared/contracts/engine-abi.js";
import type { Instr } from "../wasm/model/instructions.js";
import type { PhysicalModuleStorage } from "../wasm/physical/module-reservations.js";
import { numberAt } from "./joined-library.js";

/** Whether `program` gives texts to the engine. */
export const asksForEngine = (program: PhysicalModuleStorage): boolean => askedPosition(program, ENGINE) !== undefined;

/** `program`, which is used up, with the engine whose file is `bytes`. It can get no imports afterwards. */
export function withEngine<M extends PhysicalModuleStorage>(program: M, bytes: Uint8Array, privateMemory = false): M {
  const module = openModule(program);
  const engine = parseObject("QuickJS", bytes);
  const stub = askedPosition(module, ENGINE);
  const imports = engine.imports.map((entry) =>
    addCoreFunction(module, engine, entry.typeIdx!, entry.name, answerFor(module, entry)),
  );
  return joinNumericEngine(module, engine, imports, stub, ENGINE_FILE.export, "quickjs:", privateMemory).module;
}

/** Install a numeric (f64, f64) -> f64 entry and relocate its table, memory and active segments together. */
export function joinNumericEngine<M extends PhysicalModuleStorage>(
  module: M,
  engine: ParsedObject,
  imports: number[],
  stub: number | undefined,
  entry: string,
  prefix: string,
  privateMemory: boolean,
) {
  const target = engine.exports.find(({ name, kind }) => name === entry && kind === 0);
  if (!target || engine.tables.length !== 1 || engine.memories.length !== 1 || engine.imports.length !== imports.length)
    throw new Error(`Invalid embedded engine for ${entry}`);
  const memory = takeMemory(module, engine, privateMemory);
  const map = appendCore(module, engine, imports, memory, prefix);
  addTableAndData(module, engine, map);
  const entryIndex = map("function", target.index);
  replaceBody(module, stub, {
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "local.get", index: 1 },
      { op: "call", funcIdx: entryIndex },
    ],
  });
  return { module, entryIndex };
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
 * WASI ends the process for a module with a second memory. A linked reactor already owns the remaining
 * addresses, so its workerd command keeps the engine heap in a private memory.
 */
function takeMemory(module: PhysicalModuleStorage, { memories }: ParsedObject, privateMemory: boolean): number {
  const hasObjects = module.types.some(({ kind }) => kind !== "func");
  module.memories = hasObjects && !privateMemory ? memories : [...module.memories, ...memories];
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
