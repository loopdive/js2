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
import { absentReads, readLocals } from "./wide-record-absence.js";
import { hashedKey, readBody } from "./wide-record-access.js";
import { type WideLayout } from "./wide-record-layout.js";
import {
  cachedRows,
  type GeneralAccess,
  loadWideRecord,
  placeAccess,
  type PlacedAccess,
} from "./wide-record-places.js";
import { firstTableRead, tableKeyRead, type TableRead } from "./wide-record-tables.js";

/**
 * A fused read takes a mark where a plain Get takes the receiver, which is the object itself in the reads here. A probe
 * takes neither, and its null leaves the read to the Get behind it.
 */
interface GeneralRead extends GeneralAccess {
  readonly kind: "fused" | "get" | "probe";
}

const [OBJECT, KEY, KEY_PLACE] = [0, 1, 2];

// Only choose where to probe. A catalog name does not prove that the prototype or method is original.
const collectionMethods = new Set<string>(
  SIZED_COLLECTIONS.flatMap((collection) => nativeCollectionMembers(collection).map(([name]) => name)),
);

/** What the place of the key knows about records without it, with the locals from `first` on. */
function recordAbsence(d: WideLayout, first: number, { owner, shape }: { owner: number; shape: number }) {
  const undefinedGlobal = d.records?.undefinedGlobal;
  if (undefinedGlobal === undefined) return;
  const { at, locals } = localSlotTable(first, readLocals(d));
  return { locals, reads: absentReads(d, { owner, shape, key: KEY, place: KEY_PLACE, at }, undefinedGlobal) };
}

/** (object, key, place): Get of a literal key. */
function wideKeyReader(d: WideLayout, typeIdx: number, slow: number, kind: TableRead): WasmFunction<NeutralInstr> {
  const table = firstTableRead(d, KEY_PLACE, kind);
  const first = KEY_PLACE + 1 + table.locals.length;
  const { at, locals } = localSlotTable(first, {
    owner: { name: "wide", type: nullableRef(d.record) },
    shape: { name: "shape", type: nullableRef(d.shape) },
  });
  const rows = cachedRows(d, KEY_PLACE, first + locals.length, at);
  const absence = recordAbsence(d, first + locals.length + rows.locals.length, at);
  return {
    name: kind === "collection" ? "__read_collection_method" : "__read_wide_key",
    typeIdx,
    exported: false,
    locals: [...table.locals, ...locals, ...rows.locals, ...(absence?.locals ?? [])],
    body: [
      table.body,
      block([
        ...loadWideRecord(d, at.owner, at.shape),
        ...rows.access([...trainOwnRead(d, KEY_PLACE, OBJECT), { op: "return" }]),
        ...(absence ? [absence.reads.known] : []),
      ]),
      get(OBJECT),
      get(KEY),
      get(KEY_PLACE),
      { op: "return_call", funcIdx: slow },
    ],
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
  // A probe leaves the tables and the prototypes to the Get behind it.
  const { access, mark, table } =
    general.kind === "probe"
      ? { access: { kind: "probe" } as const, mark: [], table: undefined }
      : {
          access: { kind: "get", get: calls.get, receiver: OBJECT } as const,
          mark: [general.kind === "fused" ? n(0) : get(OBJECT)],
          table: tableKeyRead(d, 3 + locals.length),
        };
  const absence = recordAbsence(d, 3 + locals.length + (table?.locals.length ?? 0), at);
  const ask = (funcIdx: number): NeutralInstr[] => [get(OBJECT), get(KEY), ...mark, { op: "call", funcIdx }];
  return {
    name: "__module_cold_chunk_wide_key",
    typeIdx,
    exported: false,
    locals: [...locals, ...(table?.locals ?? []), ...(absence?.locals ?? [])],
    body: body(
      [
        block([
          ...guardLiveRecord(d, OBJECT, at.owner),
          ...hashedKey(d, at),
          ...readBody(d, at, calls, access, {
            found: remember,
            loaded: trainOwnRead(d, KEY_PLACE, OBJECT),
            inherited: table?.inherited,
            answered: absence?.reads.learn,
          }),
        ]),
      ],
      ask(general.index),
      [...(table ? [table.body] : []), ...ask(general.ordinary)],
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
  withPlace: append(wideKeyReader(d, type, slow, kind === "probe" ? "probe" : "get")),
  replacesLast: kind !== "probe",
  takes: () => true,
  variant: {
    takes: (name) =>
      (d.arrays?.prototype !== undefined && arrayMethodNames.has(name)) ||
      (!!d.collectionSizes && (collectionMethods.has(name) || (name === "size" && d.collectionSizes.length > 0))),
    emit: () => wideKeyReader(d, type, slow, "collection"),
  },
  keyOf: (code) => (row, start) => {
    const [object, key, last] = [row - 3, row - 2, row - 1];
    if (kind === "probe") return last >= start ? last : undefined;
    if (kind === "fused") return key >= start && code.is(last, "i32.const") ? key : undefined;
    return object >= start && code.sameLocal(object, last) ? key : undefined;
  },
});
