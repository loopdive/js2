// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9496) A read of a literal key from a wide record, by its slot (`wide-record-places.ts`).
import {
  i32Const as n,
  localGet as get,
  block,
  localSlotTable,
  nullableRef,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { trainOwnRead } from "./wide-field-training.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { arrayMethodNames } from "./realm-feature-groups.js";
import { SIZED_COLLECTIONS, nativeCollectionMembers } from "../../../shared/contracts/keyed-collections.js";
import { guardLiveRecord } from "./record-table-reads.js";
import { hashedKey, readBody } from "./wide-record-access.js";
import { PLACE, type WideLayout } from "./wide-record-layout.js";
import {
  cachedRows,
  type GeneralAccess,
  loadWideRecord,
  placeAccess,
  type PlacedAccess,
} from "./wide-record-places.js";
import { firstTableRead, tableKeyRead } from "./wide-record-tables.js";

/** A fused read takes a mark where a plain Get takes the receiver, which is the object itself in the reads here. */
interface GeneralRead extends GeneralAccess {
  readonly kind: "fused" | "get";
}

const [OBJECT, KEY, KEY_PLACE] = [0, 1, 2];

// Only choose where to probe. A catalog name does not prove that the prototype or method is original.
const collectionMethods = new Set<string>(
  SIZED_COLLECTIONS.flatMap((collection) => nativeCollectionMembers(collection).map(([name]) => name)),
);

/** The receiver as a wide record with its shape, and the rows of the place to try on it. Leaves the block on a miss. */
function rowRead(d: WideLayout, first: number, fields: readonly number[]) {
  const { at, locals } = localSlotTable(first, {
    owner: { name: "wide", type: nullableRef(d.record) },
    shape: { name: "shape", type: nullableRef(d.shape) },
  });
  const rows = cachedRows(d, KEY_PLACE, first + locals.length, at);
  const hit = [...trainOwnRead(d, KEY_PLACE, OBJECT), { op: "return" } as const];
  return {
    locals: [...locals, ...rows.locals],
    body: block([...loadWideRecord(d, at.owner, at.shape), ...rows.access(hit, undefined, fields)]),
  };
}

const passOn = (funcIdx: number): NeutralInstr[] => [
  get(OBJECT),
  get(KEY),
  get(KEY_PLACE),
  { op: "return_call", funcIdx },
];

/**
 * (#10745) (object, key, place): Get of a literal key whose record has it in the row it had last. Nothing else is in
 * here, so that the native path can copy the hit to every site (`src/native/unit-imports.ts`). A record has no table
 * while it has a shape (`firstTableRead`), so asking the row first gives the same answer.
 */
function wideKeyFront(d: WideLayout, typeIdx: number, rest: number): WasmFunction<NeutralInstr> {
  const row = rowRead(d, KEY_PLACE + 1, [PLACE.last]);
  return { name: "__read_wide_key", typeIdx, exported: false, locals: row.locals, body: [row.body, ...passOn(rest)] };
}

/** (object, key, place): the table of an ordinary object, then the rows `fields` of a record, then the general read. */
function wideKeyReader(
  d: WideLayout,
  typeIdx: number,
  slow: number,
  fields: readonly number[],
  method = false,
): WasmFunction<NeutralInstr> {
  const table = firstTableRead(d, KEY_PLACE, method);
  const row = rowRead(d, KEY_PLACE + 1 + table.locals.length, fields);
  return {
    name: method ? "__read_collection_method" : "__read_wide_key_table",
    typeIdx,
    exported: false,
    locals: [...table.locals, ...row.locals],
    body: [table.body, row.body, ...passOn(slow)],
  };
}

/** Keep the general getter and the full shape search out of the first probe's frame. */
export function wideKeyFallback(
  d: WideLayout,
  typeIdx: number,
  calls: { readonly slot: number; readonly get: number },
  general: GeneralRead,
): WasmFunction<NeutralInstr> {
  const { at, locals, body, remember } = placeAccess(d, KEY_PLACE);
  const ask = (funcIdx: number): NeutralInstr[] => [
    get(OBJECT),
    get(KEY),
    general.kind === "fused" ? n(0) : get(OBJECT),
    { op: "call", funcIdx },
  ];
  const table = tableKeyRead(d, 3 + locals.length);
  const access = { kind: "get", get: calls.get, receiver: OBJECT } as const;
  return {
    name: "__module_cold_chunk_wide_key",
    typeIdx,
    exported: false,
    locals: [...locals, ...table.locals],
    body: body(
      [
        block([
          ...guardLiveRecord(d, OBJECT, at.owner),
          ...hashedKey(d, at),
          ...readBody(d, at, calls, access, {
            found: remember,
            loaded: trainOwnRead(d, KEY_PLACE, OBJECT),
            ...table.inherited,
          }),
        ]),
      ],
      ask(general.index),
      [table.body, ...ask(general.ordinary)],
    ),
  };
}

export const placedRead = (
  d: WideLayout,
  { kind, index }: GeneralRead,
  type: number,
  slow: number,
  append: (fn: WasmFunction<NeutralInstr>) => number,
): PlacedAccess => ({
  kind: "read",
  index,
  withPlace: append(wideKeyFront(d, type, append(wideKeyReader(d, type, slow, [PLACE.before])))),
  takes: () => true,
  variant: {
    takes: (name) =>
      (d.arrays?.prototype !== undefined && arrayMethodNames.has(name)) ||
      (!!d.collectionSizes && (collectionMethods.has(name) || (name === "size" && d.collectionSizes.length > 0))),
    emit: () => wideKeyReader(d, type, slow, [PLACE.last, PLACE.before], true),
  },
  keyOf: (code) => (row, start) => {
    const [object, key, last] = [row - 3, row - 2, row - 1];
    if (kind === "fused") return key >= start && code.is(last, "i32.const") ? key : undefined;
    return object >= start && code.sameLocal(object, last) ? key : undefined;
  },
});
