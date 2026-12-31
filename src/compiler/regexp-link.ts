// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The pattern compiler and interpreter of a Prepared program as a companion Wasm module. Its
// imports come from that instance, including its exception tag and (on
// Linear) the allocator and memory. A table installs the reverse edges
// before start, so matching never crosses a JavaScript callback.
import { emitBinary } from "../emit/binary.js";
import { resolveLayout } from "../emit/resolve-layout.js";
import { createEmptyModule, type ImportDesc, type Instr, type WasmModule } from "../ir/types.js";
import type { EmittedSupportFunctionReceipt } from "../ir/prepared-program/program-consumer.js";
import { isDropped } from "../wasm/physical/started-module.js";
import { walkInstructionDag } from "../wasm/model/instruction-walk.js";
import { importCount, physicalFunctionType } from "../wasm/physical/validate-module.js";

const PREFIX = "js2.regexp.";
const START = PREFIX + "start";

/** Select only compiler reservations, even if a user's function has the same spelling. */
export function regExpEngineSlots(support: readonly EmittedSupportFunctionReceipt[]): number[] {
  return support.flatMap(({ key, index }) =>
    /:regexp-vm:(run|class-match|linear:[^:]+)$/.test(key) || /:regexp-compiler:[a-zA-Z0-9_-]+$/.test(key)
      ? [index]
      : [],
  );
}

/** Static links already share the VM in the program's physical reservations. */
export function separateRegExp(
  module: WasmModule,
  slots: readonly number[],
): { module: WasmModule; regExpModule?: Uint8Array } {
  const functions = module.functions;
  const selected = slots.filter((i) => !isDropped(functions[i]!));
  if (!selected.length) return { module };
  if (module.imports.length) throw new Error("separate RegExp requires a standalone module without host imports");
  if (module.exports.some((e) => e.name.startsWith(PREFIX))) throw new Error("reserved RegExp link export");
  const layout = resolveLayout(module);
  const app = { ...module, exports: [...module.exports], tables: [...module.tables], functions: [...functions] };
  const engine = createEmptyModule();
  // Identical recursive groups on both sides, including the signatures of callbacks.
  engine.types = module.types;
  engine.canonicalRuntimeRecGroup = module.canonicalRuntimeRecGroup;
  const bindings = new Map<string, number>();
  const bind = (index: number, desc: ImportDesc) => {
    const name = PREFIX + desc.kind + index;
    const previous = bindings.get(name);
    if (previous !== undefined) return previous;
    const slot = importCount(engine, desc.kind);
    bindings.set(name, slot);
    engine.imports.push({ module: "program", name, desc });
    app.exports.push({ name, desc: { kind: desc.kind, index } });
    return slot;
  };

  const table = { elementType: "funcref", min: selected.length, max: selected.length };
  const tableIdx = app.tables.push(table) - 1;
  bind(tableIdx, { kind: "table", ...table });
  if (module.memories.length) bind(0, { kind: "memory", ...module.memories[0]! });
  const moved = new Map(selected.map((index, position) => [index, position]));
  const internal: { op: "call" | "return_call"; funcIdx: number }[] = [];
  for (const [index, slot] of moved) {
    const fn = functions[index]!;
    const copy = structuredClone(fn);
    const visited = new Set<Instr>();
    walkInstructionDag(copy.body, (ins) => {
      if (visited.has(ins)) return;
      visited.add(ins);
      if (ins.op === "call" || ins.op === "return_call") {
        const target = layout.func(ins.funcIdx);
        const position = moved.get(target);
        if (position === undefined) ins.funcIdx = bind(target, { kind: "func", typeIdx: functions[target]!.typeIdx });
        else {
          ins.funcIdx = position;
          internal.push(ins);
        }
      } else if (ins.op === "global.get" || ins.op === "global.set") {
        const global = layout.global(ins.index);
        const { type, mutable } = module.globals[global]!;
        ins.index = bind(global, { kind: "global", type, mutable });
      } else if (ins.op === "throw") {
        ins.tagIdx = bind(ins.tagIdx, { kind: "tag", typeIdx: module.tags[ins.tagIdx]!.typeIdx });
      }
    });
    engine.functions.push(copy);
    const { params } = physicalFunctionType(module, fn.typeIdx);
    const body: Instr[] = params.map((_, index) => ({ op: "local.get", index }));
    body.push({ op: "i32.const", value: slot }, { op: "call_indirect", typeIdx: fn.typeIdx, tableIdx });
    app.functions[index] = { ...fn, locals: [], body };
  }
  const first = importCount(engine, "func");
  for (const call of internal) call.funcIdx += first;
  engine.elements.push({
    tableIdx: 0,
    offset: [{ op: "i32.const", value: 0 }],
    funcIndices: selected.map((_, i) => first + i),
  });
  if (app.startFuncIdx !== undefined) {
    app.exports.push({ name: START, desc: { kind: "func", index: app.startFuncIdx } });
    app.startFuncIdx = undefined;
  }
  return { module: app, regExpModule: emitBinary(engine) };
}
