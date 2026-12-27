// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9614) The methods of a text, `text.charCodeAt`, are read from their entries of String.prototype instead of searching
// its table each time. A program can replace, delete or redefine a method: the entry says so.
import { globalGet, localGet as get, objectIs, recordGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { maskOwnDataEntryFlags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import { atPosition, SOURCE_POS } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { contains, seek } from "../../../wasm/physical/code-columns.js";
import { projectionRewriter } from "./closed-projection.js";
import { type RealmCellSlots, realmCells } from "./realm-cells.js";
import { literalKeyOperands } from "./receiver-helper-sites.js";

export interface StringMethodSlots extends RealmCellSlots {
  /** (value, key): the method of a text by a key, null where the general Get has to answer. */
  readonly read: number;
  /** The type of every text. */
  readonly text: number;
  readonly hashedString: number;
}

const miss = { op: "br_if", depth: 0 } as const;

/** (value, key, entry): the read of {@link StringMethodSlots.read}, which asks the entry of the key first. */
const cellReader = (slots: StringMethodSlots, typeIdx: number): WasmFunction<NeutralInstr> => ({
  name: "__read_string_method",
  typeIdx,
  exported: false,
  locals: [],
  body: [
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        ...[get(0), objectIs(slots.text), { op: "i32.eqz" } as const, miss],
        ...[get(2), { op: "object.is_null" } as const, miss],
        ...[...maskOwnDataEntryFlags(slots.entryType, 2), miss],
        ...[get(2), recordGet(slots.entryType, PROP_ENTRY_FIELD.value), { op: "return" } as const],
      ],
    },
    ...[get(0), get(1), { op: "call", funcIdx: slots.read } as const],
  ],
});

/** Sends the reads of literal method names of texts to the entries of String.prototype. */
export function readStringMethodsFromCells<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: StringMethodSlots | undefined,
): M {
  if (!slots || forcesMiss()) return mod;
  const isCall = directCallMatcher(mod);
  const cells = realmCells(mod, slots);
  const literalKeys = literalKeyOperands(mod, slots.hashedString);
  const reader = mod.functions.length;
  const reads = seek([], mod, { calls: [slots.read] });
  const functions = mod.functions.map((fn) => {
    if (!contains(fn.body, reads)) return fn;
    const literalKey = literalKeys(fn);
    const rewrite = projectionRewriter(reads, (ops, child) =>
      ops.flatMap((op, i): NeutralInstr[] => {
        const key = isCall(op, slots.read) ? literalKey(ops[i - 1]) : undefined;
        if (key === undefined) return [rewriteChildren(op, child)];
        return [globalGet(cells.of(key)), atPosition<NeutralInstr>({ op: "call", funcIdx: reader }, op[SOURCE_POS])];
      }),
    );
    return withBody(fn, rewrite(fn.body));
  });
  if (!cells.used()) return mod;
  const any = { kind: "anyref" } as const;
  const typeIdx = indexPhysicalTypes(mod.types).entries.length;
  return {
    ...mod,
    types: [...mod.types, { kind: "func", params: [any, any, cells.type], results: [any] }],
    globals: cells.globals(),
    functions: [...cells.setAtStart(functions), cellReader(slots, typeIdx)],
  };
}
