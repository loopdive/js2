// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9059) A program's top-level code, run while compiling: the WasmGC counterpart of `linear/evaluated-startup.ts`. The
// emitted module only makes the objects that are left.

import { withoutFinishedSetups } from "../../../wasm/physical/finished-setups.js";
import { isPacked } from "../../../wasm/physical/numeric-signatures.js";
import { opNumber } from "../../../wasm/physical/operation-numbers.js";
import { type PackedCode, packFunction, type PackedStorage } from "../../../wasm/physical/packed-code.js";
import { type ModuleStart, withStepLimit } from "../../../wasm/physical/started-module.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import type { withStoredTexts } from "../texts/stored-texts.js";
import { startedSources } from "./started-sources.js";
import { startedOwnDataRows } from "./own-data-rows.js";
import { ConstantObjects } from "./constant-objects.js";
import { creationOrder } from "./creation-order.js";
import { ObjectLoader } from "./object-loader.js";
import { stateReader, withStateReaders } from "./object-readers.js";
import { objectTypes, type ObjectTypes } from "./object-types.js";
import { readStartedHeap, type StartedHeap, VALUE_BYTES } from "./started-heap.js";

const GLOBAL_GET = opNumber("global.get");
const GLOBAL_SET = opNumber("global.set");

/** `module` with its start already done, or `module` itself when it has none or it must stay at run time. */
export function evaluateStartup<M extends PackedStorage>(
  module: M,
  start: ModuleStart,
  store?: typeof withStoredTexts,
): M {
  // The state of a table or a memory is not read.
  if (module.startFuncIdx === undefined || module.imports.length || module.tables.length || module.memories.length)
    return module;
  const types = objectTypes(module.types);
  // There is no instruction for reading a packed field in our model.
  if ([...types.values()].some(({ kind, slots }) => kind === "struct" && slots.some(({ type }) => isPacked(type))))
    return module;
  // The limit is for the program, not for reading what it made.
  const started = start.run(withStateReaders(withStepLimit(module, start), types));
  if (!started) return module;
  const alreadyThere = module.globals.reduce((total, { init }) => total + init.length, 0);
  const room = alreadyThere * VALUE_BYTES + start.room(started.size);
  const reader = stateReader(started.exports, types);
  const goesOn = withoutFinishedSetups(module, reader.global);
  const heap = readStartedHeap(reader, types, goesOn, room);
  const rows = heap && startedOwnDataRows(goesOn, heap, room, types);
  if (rows) {
    const built = withObjects(goesOn, rows, types, store);
    if (built) return built;
  }
  return (heap && withObjects(goesOn, heap, types, store)) ?? module;
}

/** `module` that begins with the objects of `heap`, or nothing when no code can make them. */
function withObjects<M extends PackedStorage>(
  module: M,
  heap: StartedHeap,
  types: ObjectTypes,
  store?: typeof withStoredTexts,
): M | undefined {
  const creation = creationOrder(heap, module.globals, types);
  if (!creation) return undefined;
  const uses = countUsers(heap);
  const shared = new Set(creation.shared);
  const constants = new ConstantObjects(heap, module.globals, types);
  if (!constants.write(creation.constants, (id) => shared.has(id) || uses[id]! > 1)) return undefined;
  const positions = new Map<number, number>();
  for (const [index, value] of heap.globals) {
    const position = constants.place(index, value);
    if (position === undefined) return undefined;
    positions.set(index, position);
  }

  const { code } = module;
  code.keepOnly(heap.functions.map(({ list }) => list));
  moveGlobals(code, positions);
  const evaluated: M = {
    ...module,
    startFuncIdx: undefined,
    functions: heap.functions,
    globals: constants.globals,
    exports: heap.exports.map(({ name, desc }) => ({
      name,
      desc: desc.kind === "global" ? { ...desc, index: positions.get(desc.index)! } : desc,
    })),
  };
  if (!creation.others.length && !creation.late.length && !constants.unfilled.size)
    return store ? store(evaluated, true) : evaluated;
  const { order, sources } = store
    ? startedSources(heap, creation, module.types, uses, constants)
    : { order: creation };
  const others = new Set(order.others);
  const globals = [...heap.globals].flatMap(([index, value]) =>
    value.kind === "object" && others.has(value.object)
      ? [{ index: positions.get(index)!, type: module.globals[index]!.type, object: value.object }]
      : [],
  );
  const {
    module: added,
    segments,
    start,
  } = new ObjectLoader(
    { heap, types, order, constants, globals },
    {
      type: indexPhysicalTypes(module.types).entries.length,
      function: evaluated.functions.length,
      global: constants.globals.length + (sources?.texts.length ?? 0),
      data: evaluated.dataSegments.length,
    },
  );
  const result: M = {
    ...evaluated,
    startFuncIdx: start,
    types: [...evaluated.types, ...added.types],
    functions: [...evaluated.functions, ...added.functions.map((fn) => packFunction(code, fn))],
    globals: [...evaluated.globals, ...added.globals],
    dataSegments: [...evaluated.dataSegments, ...segments.map((bytes) => ({ offset: 0, bytes, passive: true }))],
  };
  return store ? store(result, true, sources) : result;
}

function countUsers({ globals, objects }: StartedHeap): Uint32Array {
  const users = new Uint32Array(objects.length);
  for (const value of globals.values()) if (value.kind === "object") users[value.object]!++;
  for (const { values } of objects) for (const value of values) if (value.kind === "object") users[value.object]!++;
  return users;
}

/** Rewrites code for a module that has its globals at `positions`. */
function moveGlobals(code: PackedCode, positions: ReadonlyMap<number, number>): void {
  const { op } = code;
  for (let list = 0; list < code.lists; list++)
    for (let row = code.start(list); row < code.end(list); row++)
      if (op[row] === GLOBAL_GET || op[row] === GLOBAL_SET) code.setWord(row, 0, positions.get(code.word(row, 0))!);
}
