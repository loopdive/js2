// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9614) The methods of a text, `text.charCodeAt`, are read from their entries of String.prototype instead of searching
// its table each time. A program can replace, delete or redefine a method: the entry says so.
import {
  eqz,
  globalGet,
  localGet as get,
  miss,
  objectIs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { maskOwnDataEntryFlags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { atPosition } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { type CodeEntry, type Packed, packFunction } from "../../../wasm/physical/packed-code.js";
import { listRewriter, rowsBetween } from "../../../wasm/physical/packed-lists.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import { literalKeyRows } from "./literal-property-key.js";
import { type RealmCellSlots, realmCells } from "./realm-cells.js";

export interface StringMethodSlots extends RealmCellSlots {
  /** (value, key): the method of a text by a key, null where the general Get has to answer. */
  readonly read: number;
  /** The type of every text. */
  readonly text: number;
  readonly hashedString: number;
}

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
        ...[get(0), objectIs(slots.text), eqz, miss],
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
  mod: Packed<M>,
  slots: StringMethodSlots | undefined,
): Packed<M> {
  if (!slots || forcesMiss()) return mod;
  const { code } = mod;
  const calls = rowCallMatcher(mod);
  const cells = realmCells(mod, slots);
  const literalKeys = literalKeyRows(mod, slots.hashedString);
  const reader = mod.functions.length;
  const isRead = (row: number) => calls(row, slots.read);
  const reads = code.holding(isRead);
  const functions = mod.functions.map((fn) => {
    if (!reads(fn.list)) return fn;
    const literalKey = literalKeys(fn);
    const rewrite = listRewriter(code, isRead, (list, child) => {
      const start = code.start(list);
      return rowsBetween(start, code.end(list)).flatMap((row): CodeEntry[] => {
        const key = row > start && isRead(row) ? literalKey(row - 1) : undefined;
        if (key === undefined) return [code.withNested(row, child)];
        return [
          globalGet(cells.of(key)),
          atPosition<NeutralInstr>({ op: "call", funcIdx: reader }, code.position(row)),
        ];
      });
    });
    return { ...fn, list: rewrite(fn.list) };
  });
  if (!cells.used()) return mod;
  const any = { kind: "anyref" } as const;
  const typeIdx = indexPhysicalTypes(mod.types).entries.length;
  const started = cells.setAtStart(functions, (fn, setCells) => ({
    ...fn,
    list: code.add([...code.rowsOf(fn.list), ...setCells]),
  }));
  return {
    ...mod,
    types: [...mod.types, { kind: "func", params: [any, any, cells.type], results: [any] }],
    globals: cells.globals(),
    functions: [...started, packFunction(code, cellReader(slots, typeIdx))],
  };
}
