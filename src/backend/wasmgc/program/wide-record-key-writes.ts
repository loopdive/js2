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
  unlessSame,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { guardExtensible, guardLiveRecord } from "./record-table-reads.js";
import { hashedKey, type WideCalls, writeBody } from "./wide-record-access.js";
import { matchesReference, PLACE, SHAPE, type WideLayout } from "./wide-record-layout.js";
import { storeRow } from "./wide-record-values.js";
import { cachedRows, type GeneralAccess, placeAccess, type PlacedAccess } from "./wide-record-places.js";
import { provenAbsent } from "./wide-record-shapes.js";

const done: NeutralInstr[] = [n(1), { op: "return" }];

const [OBJECT, KEY, VALUE, KEY_PLACE] = [0, 1, 2, 3];

/**
 * (object, key, value, place): Set of a literal key with the object as the receiver. An object that lacks the key gets
 * the shape that an object with its shape got last, or the one that an object got with this key last.
 */
export function wideKeyWriter(
  d: WideLayout,
  typeIdx: number,
  calls: WideCalls,
  general: GeneralAccess,
  array: number | undefined,
): WasmFunction<NeutralInstr> {
  const { at, locals, body, remember } = placeAccess(d, KEY_PLACE);
  const rows = cachedRows(d, KEY_PLACE, KEY_PLACE + 1 + locals.length, at.shape);
  const next = (field: keyof typeof SHAPE): NeutralInstr[] => [get(at.next), recordGet(d.shape, SHAPE[field])];
  /** Leaves where the shape that `candidate` gives is not certain to be the object's shape with the key. */
  const appendBy = (candidate: NeutralInstr[], follows: NeutralInstr[]): NeutralInstr =>
    block([
      ...candidate,
      tee(at.next),
      { op: "object.is_null" },
      { op: "br_if", depth: 0 },
      ...follows,
      ...[...next("key"), ...matchesReference(KEY), eqz, miss],
      ...guardExtensible(d, at.owner),
      ...provenAbsent(d, at.owner, at.next),
      ...[get(at.owner), get(at.next), get(VALUE), { op: "call", funcIdx: calls.append } as const],
      ...done,
    ]);
  const ask = (funcIdx: number): NeutralInstr[] => [
    get(OBJECT),
    get(KEY),
    get(VALUE),
    get(OBJECT),
    { op: "call", funcIdx },
  ];
  return {
    name: "__write_wide_key",
    typeIdx,
    exported: false,
    locals: [...locals, ...rows.locals],
    body: body(
      [
        appendBy([get(at.shape), recordGet(d.shape, SHAPE.last)], []),
        appendBy([get(KEY_PLACE), recordGet(d.place, PLACE.next)], [...next("parent"), get(at.shape), ...unlessSame]),
        ...rows.tryRows([...storeRow(d, at.owner, [get(rows.row)], VALUE), ...done]),
        block([
          ...guardLiveRecord(d, OBJECT, at.owner),
          ...hashedKey(d, at),
          ...writeBody(
            d,
            at,
            calls,
            { kind: "set" },
            {
              found: remember,
              appended: [get(KEY_PLACE), get(at.next), recordSet(d.place, PLACE.next)],
            },
          ),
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

export const placedWrite = ({ index }: GeneralAccess, withPlace: number): PlacedAccess => ({
  kind: "write",
  index,
  withPlace,
  keyOf: (_, setKey) => setKey,
  // An array keeps its elements and its length outside of ordinary entries (`wide-record-array-keys.ts`).
  takes: (name) => name !== undefined && name !== "length" && !/^\d/.test(name),
});
