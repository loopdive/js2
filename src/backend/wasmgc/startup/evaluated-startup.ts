// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9059) A program's top-level code, run while compiling: the WasmGC counterpart of `linear/evaluated-startup.ts`. The
// emitted module only makes the objects that are left.

import type { LoweredInstr } from "../../../wasm/model/neutral-instructions.js";
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import { withoutFinishedSetups } from "../../../wasm/physical/finished-setups.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { roomIn, type StartModule, withStepLimit } from "../../../wasm/physical/started-module.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { ConstantObjects } from "./constant-objects.js";
import { creationOrder } from "./creation-order.js";
import { ObjectLoader } from "./object-loader.js";
import { isPacked, stateReader, withStateReaders } from "./object-readers.js";
import { objectTypes, type ObjectTypes } from "./object-types.js";
import { readStartedHeap, type StartedHeap } from "./started-heap.js";

/** What one value of an object takes in the module, about. */
const VALUE_BYTES = 3;

/** `module` with its start already done, or `module` itself when it has none or it must stay at run time. */
export function evaluateStartup<M extends PhysicalModuleStorage<LoweredInstr>>(module: M, start: StartModule): M {
  // The state of a table or a memory is not read.
  if (module.startFuncIdx === undefined || module.imports.length || module.tables.length || module.memories.length)
    return module;
  const types = objectTypes(module.types);
  // There is no instruction for reading a packed field in our model.
  if ([...types.values()].some(({ kind, slots }) => kind === "struct" && slots.some(({ type }) => isPacked(type))))
    return module;
  // The limit is for the program, not for reading what it made.
  const started = start(withStateReaders(withStepLimit(module), types));
  if (!started) return module;
  const alreadyThere = module.globals.reduce((total, { init }) => total + init.length, 0);
  const room = alreadyThere + roomIn(started.size) / VALUE_BYTES;
  const reader = stateReader(started.exports, types);
  const goesOn = withoutFinishedSetups(module, reader.global);
  const heap = readStartedHeap(reader, types, goesOn, room);
  return (heap && withObjects(goesOn, heap, types)) ?? module;
}

/** `module` that begins with the objects of `heap`, or nothing when no code can make them. */
function withObjects<M extends PhysicalModuleStorage<LoweredInstr>>(
  module: M,
  heap: StartedHeap,
  types: ObjectTypes,
): M | undefined {
  const order = creationOrder(heap, module.globals, types);
  if (!order) return undefined;
  const constants = new ConstantObjects(heap, module.globals, types);
  if (!constants.write(order.constants, isUsedTwice(heap, new Set(order.shared)))) return undefined;
  const positions = new Map<number, number>();
  for (const [index, value] of heap.globals) {
    const position = constants.place(index, value);
    if (position === undefined) return undefined;
    positions.set(index, position);
  }

  const moved = withGlobalsAt(positions);
  const evaluated: M = {
    ...module,
    startFuncIdx: undefined,
    functions: heap.functions.map((fn) => withBody(fn, moved(fn.body))),
    globals: constants.globals,
    exports: heap.exports.map(({ name, desc }) => ({
      name,
      desc: desc.kind === "global" ? { ...desc, index: positions.get(desc.index)! } : desc,
    })),
  };
  const others = new Set(order.others);
  const globals = [...heap.globals].flatMap(([index, value]) =>
    value.kind === "object" && others.has(value.object)
      ? [{ index: positions.get(index)!, type: module.globals[index]!.type, object: value.object }]
      : [],
  );
  if (!order.others.length && !order.late.length) return evaluated;
  const {
    module: added,
    segments,
    start,
  } = new ObjectLoader(
    { heap, types, order, constants, globals },
    {
      type: indexPhysicalTypes(module.types).entries.length,
      function: module.functions.length,
      global: constants.globals.length,
      data: module.dataSegments.length,
    },
  );
  return {
    ...evaluated,
    startFuncIdx: start,
    types: [...module.types, ...added.types],
    functions: [...evaluated.functions, ...added.functions],
    globals: [...evaluated.globals, ...added.globals],
    dataSegments: [...module.dataSegments, ...segments.map((bytes) => ({ offset: 0, bytes, passive: true }))],
  };
}

function isUsedTwice({ globals, objects }: StartedHeap, shared: ReadonlySet<number>): (object: number) => boolean {
  const users = new Uint32Array(objects.length);
  for (const value of [...globals.values(), ...objects.flatMap(({ values }) => values)])
    if (value.kind === "object") users[value.object]!++;
  return (object) => shared.has(object) || users[object]! > 1;
}

/** Rewrites code for a module that has its globals at `positions`. A list that two bodies share stays one. */
function withGlobalsAt(positions: ReadonlyMap<number, number>): (body: LoweredInstr[]) => LoweredInstr[] {
  const lists = new Map<LoweredInstr[], LoweredInstr[]>();
  const move = (body: LoweredInstr[]): LoweredInstr[] => {
    const known = lists.get(body);
    if (known) return known;
    const moved = body.map((instr) =>
      instr.op === "global.get" || instr.op === "global.set"
        ? { ...instr, index: positions.get(instr.index)! }
        : rewriteChildren(instr, move),
    );
    lists.set(body, moved);
    return moved;
  };
  return move;
}
