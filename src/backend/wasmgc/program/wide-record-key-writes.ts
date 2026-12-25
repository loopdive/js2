// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9496) An assignment `object.key = value` of a literal key, by what its place in the code remembers
// (`wide-record-places.ts`): the slot of a key the object has, or the shape before and after a key it gets.
import {
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  recordGet,
  ifEmpty,
  i32Const as n,
  i32Local,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { accessLocals, hashedKey, type WideCalls } from "./wide-record-access.js";
import { SHAPE, shapeOf, storeWideValue, type WideLayout } from "./wide-record-layout.js";
import {
  fromPlace,
  guardChain,
  guardRememberedChain,
  guardShaped,
  guardSlot,
  loadPlace,
  type MemoryGlobals,
  rememberChain,
  rememberSlot,
  toPlace,
} from "./wide-record-places.js";

const miss = { op: "br_if", depth: 0 } as const;
const ret = { op: "return" } as const;
const eqz = { op: "i32.eqz" } as const;
const isNull = { op: "object.is_null" } as const;
const same = { op: "object.same" } as const;
const call = (funcIdx: number) => ({ op: "call", funcIdx }) as const;
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });

const [OBJECT, KEY, VALUE, SITE] = [0, 1, 2, 3];

/** (object, key, value, number of the place): Set of a literal key, whose receiver is the object. */
export function wideKeyWriter(
  d: WideLayout,
  typeIdx: number,
  calls: Pick<WideCalls, "slot" | "append"> & { readonly set: number; readonly absent: number },
  places: MemoryGlobals,
): WasmFunction<NeutralInstr> {
  const first = 4;
  const access = accessLocals(d, first);
  const { at: own, locals } = localSlotTable(first + access.locals.length, {
    shape: { name: "shape", type: nullableRef(d.shape) },
    keys: { name: "keys", type: nullableRef(d.keys) },
    place: { name: "place", type: nullableRef(d.place) },
    proto: { name: "proto", type: nullableRef(d.object) },
    top: { name: "top", type: nullableRef(d.object) },
    done: i32Local("done"),
  });
  const at = { ...access.at, ...own, ...places };
  const general: NeutralInstr[] = [get(OBJECT), get(KEY), get(VALUE), get(OBJECT), call(calls.set)];
  const trySlot = (field: "last" | "before"): NeutralInstr =>
    block([
      ...fromPlace(d, at, field),
      set(at.slot),
      ...guardSlot(d, { ...at, key: KEY }),
      ...storeWideValue(d, at.owner, at.slot, VALUE),
      n(1),
      ret,
    ]);
  const growAsBefore = block([
    get(at.shape),
    ...fromPlace(d, at, "shape"),
    same,
    eqz,
    miss,
    ...guardRememberedChain(d, at, at),
    get(at.owner),
    ...fromPlace(d, at, "next"),
    get(VALUE),
    call(calls.append),
    n(1),
    ret,
  ]);
  /** The general Set has stored the value: in a slot of the old shape, or in the last one of a new shape. */
  const remember: NeutralInstr[] = [
    ...hashedKey(d, at),
    ...shapeOf(d, at.owner),
    tee(at.next),
    isNull,
    miss,
    get(at.next),
    get(at.shape),
    same,
    ifEmpty<NeutralInstr>(
      [
        get(at.shape),
        get(at.key),
        get(at.hash),
        call(calls.slot),
        tee(at.slot),
        n(0),
        { op: "i32.ge_s" },
        ifEmpty(rememberSlot(d, at, at.slot)),
      ],
      [
        block([
          get(at.next),
          recordGet(d.shape, SHAPE.parent),
          get(at.shape),
          same,
          eqz,
          miss,
          get(at.next),
          recordGet(d.shape, SHAPE.key),
          get(at.key),
          same,
          eqz,
          miss,
          ...guardChain(d, at),
          // A prototype that has the key can make it read-only later.
          get(at.owner),
          get(at.key),
          get(at.hash),
          call(calls.absent),
          eqz,
          miss,
          ...toPlace(d, at, "shape", [get(at.shape)]),
          ...toPlace(d, at, "next", [get(at.next)]),
          ...rememberChain(d, at, at),
        ]),
      ],
    ),
  ];
  return {
    name: "__write_wide_key",
    typeIdx,
    exported: false,
    locals: [...access.locals, ...locals],
    body: [
      block([
        ...guardShaped(d, OBJECT, at),
        get(at.owner),
        recordGet(d.object, O.flags),
        miss,
        ...loadPlace(d, at, SITE),
        trySlot("last"),
        trySlot("before"),
        growAsBefore,
        ...general,
        set(at.done),
        block(remember),
        get(at.done),
        ret,
      ]),
      ...general,
    ],
  };
}
