// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9525) An assignment to a literal key of a wide record: the constructor's next key, or a key with a known slot
// (`wide-record-places.ts`).
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localTee as tee,
  objectAs,
  recordGet,
  recordSet,
  block,
  eqz,
  miss,
  localSlotTable,
  nullableRef,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { guardExtensible, guardLiveRecord } from "./record-table-reads.js";
import { hashedKey, type WideCalls, writeBody } from "./wide-record-access.js";
import { matchesReference, PLACE, SHAPE, type WideLayout } from "./wide-record-layout.js";
import {
  cachedRows,
  type GeneralAccess,
  loadWideRecord,
  placeAccess,
  type PlacedAccess,
} from "./wide-record-places.js";
import { provenAbsent } from "./wide-record-shapes.js";

const done: NeutralInstr[] = [n(1), { op: "return" }];

const [OBJECT, KEY, VALUE, KEY_PLACE] = [0, 1, 2, 3];

const operands = [get(OBJECT), get(KEY), get(VALUE)];
const ask = (funcIdx: number): NeutralInstr[] => [...operands, get(OBJECT), { op: "call", funcIdx }];

/** Keep the full search, array special case and ordinary setter out of the hit path. */
export function wideWriteFallback(
  d: WideLayout,
  typeIdx: number,
  calls: WideCalls,
  general: GeneralAccess,
  array: number | undefined,
): WasmFunction<NeutralInstr> {
  const { at, locals, body, remember } = placeAccess(d, KEY_PLACE);
  const literal = { found: remember, appended: [get(KEY_PLACE), get(at.next), recordSet(d.place, PLACE.next)] };
  return {
    name: "__module_cold_chunk_wide_write",
    typeIdx,
    exported: false,
    locals,
    body: body(
      [
        block([
          ...guardLiveRecord(d, OBJECT, at.owner),
          ...hashedKey(d, at),
          ...writeBody(d, at, calls, { kind: "set" }, literal),
        ]),
      ],
      ask(general.index),
      [
        ...(array === undefined
          ? []
          : [
              get(OBJECT),
              get(KEY),
              objectAs(d.hashedString),
              get(VALUE),
              get(KEY_PLACE),
              { op: "call", funcIdx: array } as const,
              ifEmpty(done),
            ]),
        ...ask(general.ordinary),
      ],
    ),
  };
}

/** A child of this shape with this key is unique (wideStep). Either prediction
 * leads to the same extensibility and prototype checks before the single append. */
function transition(d: WideLayout, shape: number, next: number): NeutralInstr {
  // From the inner block, depth 1 selects the last transition. From the
  // outer block it abandons the append and tries the cached rows.
  const leave = { op: "br_if", depth: 1 } as const;
  const key = [get(next), recordGet(d.shape, SHAPE.key), ...matchesReference(KEY)];
  return block([
    block([get(shape), recordGet(d.shape, SHAPE.last), tee(next), { op: "object.is_null" }, miss, ...key, leave]),
    get(KEY_PLACE),
    recordGet(d.place, PLACE.next),
    tee(next),
    { op: "object.is_null" },
    leave,
    get(next),
    recordGet(d.shape, SHAPE.parent),
    get(shape),
    { op: "object.same" },
    eqz,
    leave,
    ...key,
    eqz,
    leave,
  ]);
}

/** Set of a literal key with the object as receiver. */
export function wideKeyWriter(
  d: WideLayout,
  typeIdx: number,
  append: number,
  slow: number,
): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(KEY_PLACE + 1, {
    owner: { name: "wide", type: nullableRef(d.record) },
    shape: { name: "shape", type: nullableRef(d.shape) },
    next: { name: "wideNext", type: nullableRef(d.shape) },
  });
  const rows = cachedRows(d, KEY_PLACE, KEY_PLACE + 1 + locals.length, at);
  return {
    name: "__write_wide_key",
    typeIdx,
    exported: false,
    locals: [...locals, ...rows.locals],
    body: [
      block([
        ...loadWideRecord(d, at.owner, at.shape),
        block([
          transition(d, at.shape, at.next),
          ...guardExtensible(d, at.owner),
          ...provenAbsent(d, at.owner, at.next),
          get(at.owner),
          get(at.next),
          get(VALUE),
          { op: "call", funcIdx: append },
          ...done,
        ]),
        ...rows.access(done, VALUE),
      ]),
      ...operands,
      get(KEY_PLACE),
      { op: "return_call", funcIdx: slow },
    ],
  };
}

export const placedWrite = ({ index }: GeneralAccess, withPlace: number): PlacedAccess => ({
  kind: "write",
  index,
  withPlace,
  replacesLast: true,
  keyOf: (_, setKey) => setKey,
  // An array keeps its elements and its length outside of ordinary entries (`wide-record-array-keys.ts`).
  takes: (name) => name !== undefined && name !== "length" && !/^\d/.test(name),
});
