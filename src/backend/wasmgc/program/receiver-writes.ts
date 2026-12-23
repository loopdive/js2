// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  localGet as get,
  localSlotTable,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes, physicalTypeDefinition } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { inspectReceiverSites, literalLocals, savedReceiver } from "./receiver-helper-sites.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

type Children = (op: NeutralInstr, rewrite: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;
const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });

// Keep the four evaluated Set arguments intact. The literal and own-only slot are
// a prediction. A cached Get can point into a prototype and is never a write proof.
function writeBody(
  slots: NativeReceiverSlots,
  receiver: number,
  ownLookup: number,
  setter: number,
  typeIdx: number,
): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(6, {
    owner: { name: "owner", type: nullable(receiver) },
    entry: { name: "entry", type: nullable(slots.propEntry) },
  });
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  const eqz: NeutralInstr = { op: "i32.eqz" };
  return {
    name: "__set_layout_own",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          // Both base and receiver came from the same local with only loads between them.
          get(0),
          { op: "object.is", type: receiver },
          eqz,
          miss,
          get(0),
          { op: "object.as", type: receiver },
          tee(at.owner),
          { op: "record.get", type: slots.object, field: OBJECT_FIELD.flags },
          miss,
          { op: "global.get", index: slots.state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(1),
          { op: "object.is", type: slots.hashedString },
          eqz,
          miss,
          get(1),
          { op: "object.as", type: slots.hashedString },
          get(4),
          { op: "object.same" },
          eqz,
          miss,
          // Resolve after all RHS effects. The raw own probe never calls JS and
          // uses the same in-place retirement as helper reads, including reentry.
          get(at.owner),
          get(1),
          get(4),
          get(5),
          { op: "call", funcIdx: ownLookup },
          tee(at.entry),
          { op: "object.is_null" },
          miss,
          ...maskOwnDataEntryFlags(slots.propEntry, at.entry, true),
          n(flags.writable),
          { op: "i32.ne" },
          miss,
          // The closed GC projection already represents the RHS as anyref.
          get(at.entry),
          get(2),
          { op: "record.set", type: slots.propEntry, field: PROP_ENTRY_FIELD.value },
          n(1),
          { op: "return" },
        ],
      },
      get(0),
      get(1),
      get(2),
      get(3),
      { op: "call", funcIdx: setter },
    ],
  };
}

/** Reserve only already selected literal keys on a saved method receiver.
 * Re-match the complete operand sequence after compact constructor selection. */
export function planReceiverWrites(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  indices: ReadonlyMap<number, number>,
  reserve: (key: number, parent: boolean) => number,
) {
  const setter = slots.records?.set;
  if (setter === undefined || mod.imports.length) return;
  const sig = physicalTypeDefinition(mod.types, mod.functions[setter]!.typeIdx);
  if (
    sig?.kind !== "func" ||
    sig.params.length !== 4 ||
    sig.params.some((p) => p.kind !== "anyref") ||
    sig.results.length !== 1 ||
    sig.results[0]?.kind !== "i32"
  )
    return;
  const cells = new Map<number, number>();
  const plans = new Map<number, (ops: NeutralInstr[], i: number) => number | undefined>();
  for (const [index, fn] of mod.functions.entries()) {
    const saved = savedReceiver(mod, slots, fn);
    if (saved === undefined) continue;
    let literals: ReturnType<typeof literalLocals> | undefined;
    const predict = (ops: NeutralInstr[], i: number) => {
      const base = ops[i - 4],
        key = ops[i - 3],
        value = ops[i - 2],
        owner = ops[i - 1];
      if (
        base?.op !== "local.get" ||
        base.index !== saved ||
        owner?.op !== "local.get" ||
        owner.index !== base.index ||
        (value?.op !== "local.get" && value?.op !== "global.get" && value?.op !== "object.null")
      )
        return;
      if (key?.op === "global.get") return key.index;
      if (key?.op === "local.get") return (literals ??= literalLocals(fn)).get(key.index);
    };
    inspectReceiverSites(fn, (ops, i, op) => {
      if (op.op !== "call" || physicalFunctionIndex(mod, op.funcIdx) !== setter) return;
      const key = predict(ops, i);
      // The receiver read planner authenticated every global in indices.
      if (key === undefined || !indices.has(key)) return;
      cells.set(key, reserve(key, false));
      plans.set(index, predict);
    });
  }
  if (!plans.size) return;
  return function apply<M extends PhysicalModuleStorage<NeutralInstr>>(
    complete: M,
    receiver: number,
    direct: number,
    children: Children,
  ): M {
    if (direct < 0) return complete;
    const functions = [...complete.functions];
    const write = functions.length;
    let used = false;
    for (const [index, predict] of plans) {
      const fn = functions[index]!;
      const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
      const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
        const previous = memo.get(ops);
        if (previous) return previous;
        const out: NeutralInstr[] = [];
        memo.set(ops, out);
        for (const [i, op] of ops.entries()) {
          if (op.op === "call" && physicalFunctionIndex(complete, op.funcIdx) === setter) {
            const key = predict(ops, i);
            const slot = key === undefined ? undefined : cells.get(key);
            if (
              key !== undefined &&
              slot !== undefined &&
              literalPropertyKey(complete.globals[key], slots.hashedString)
            ) {
              out.push({ op: "global.get", index: key }, { op: "object.as", type: slots.hashedString }, n(slot), {
                ...op,
                funcIdx: write,
              });
              used = true;
              continue;
            }
          }
          out.push(children(op, rewrite));
        }
        return out;
      };
      functions[index] = { ...fn, body: rewrite(fn.body) };
    }
    if (!used) return complete;
    const typeIdx = indexPhysicalTypes(complete.types).entries.length;
    const types = [...complete.types];
    types.push({
      kind: "func",
      params: [...sig.params, nullable(slots.hashedString), { kind: "i32" }],
      results: sig.results,
    });
    functions.push(writeBody(slots, receiver, direct, setter, typeIdx));
    return { ...complete, types, functions };
  };
}
