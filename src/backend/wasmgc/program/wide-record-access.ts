// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9448) Get, Set and [[DefineOwnProperty]] of a wide record, in front of the general operations. An access that is
// out of the ordinary goes on there, where the first read of the property table makes the record an ordinary object.
import {
  i32Const as n,
  i32Local,
  ifEmpty,
  localGet as get,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  objectNull,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { ANY_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { guardLiveRecord } from "./compact-record-access.js";
import { hashOf, loadWideValue, SHAPE, shapeOf, storeWideValue, type WideLayout } from "./wide-record-layout.js";
import { UNCERTAIN } from "./wide-record-shapes.js";

const miss = { op: "br_if", depth: 0 } as const;
const eqz = { op: "i32.eqz" } as const;
const ret = { op: "return" } as const;
const isNull = { op: "object.is_null" } as const;
const same = { op: "object.same" } as const;
const call = (funcIdx: number) => ({ op: "call", funcIdx }) as const;
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });

/** The functions of the shapes that an access calls. */
export interface WideCalls {
  readonly slot: number;
  readonly step: number;
  readonly appends: number;
  readonly append: number;
}

/**
 * How an operation goes on for a key the record lacks. Get and Set ask the prototype, with the record as the receiver
 * (§10.1.8.1, §10.1.9.2). A probe may answer null for "not read here". A define asks nobody.
 */
export type WideAccess =
  | { readonly kind: "get"; readonly get: number; readonly receiver: number }
  | { readonly kind: "probe" }
  | { readonly kind: "set"; readonly set: number }
  | { readonly kind: "define" };

/** The parameters of every operation start with the object and the key. The value and the last operand follow. */
const [OBJECT, KEY, VALUE, LAST] = [0, 1, 2, 3];

export function wideAccess(
  fn: WasmFunction<NeutralInstr>,
  arity: number,
  d: WideLayout,
  calls: WideCalls,
  access: WideAccess,
): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(arity + fn.locals.length, {
    owner: { name: "wide", type: nullableRef(d.record) },
    key: { name: "wideKey", type: nullableRef(d.hashedString) },
    hash: i32Local("wideHash"),
    slot: i32Local("wideSlot"),
    next: { name: "wideNext", type: nullableRef(d.shape) },
  });
  const findSlot = (depth: number, hit: NeutralInstr[]): NeutralInstr[] => [
    ...shapeOf(d, at.owner),
    get(at.key),
    get(at.hash),
    call(calls.slot),
    tee(at.slot),
    n(0),
    { op: "i32.ge_s" },
    ifEmpty<NeutralInstr>([...hit, ret]),
    get(at.slot),
    n(UNCERTAIN),
    { op: "i32.eq" },
    { op: "br_if", depth },
  ];
  const proto: NeutralInstr[] = [get(at.owner), recordGet(d.object, O.proto)];
  const prototype: NeutralInstr[] = [...proto, isNull, miss, ...proto];

  const read = (inherited: NeutralInstr[]): NeutralInstr[] => [
    ...findSlot(0, loadWideValue(d, at.owner, at.slot)),
    ...inherited,
    ret,
  ];
  const write = (answer: NeutralInstr[], allowed: NeutralInstr[]): NeutralInstr[] => [
    block([
      ...shapeOf(d, at.owner),
      recordGet(d.shape, SHAPE.last),
      tee(at.next),
      isNull,
      ifEmpty<NeutralInstr>(
        [],
        [get(at.next), recordGet(d.shape, SHAPE.key), get(at.key), same, { op: "br_if", depth: 1 }],
      ),
      ...findSlot(1, [...storeWideValue(d, at.owner, at.slot, VALUE), ...answer]),
      ...shapeOf(d, at.owner),
      get(at.key),
      call(calls.step),
      tee(at.next),
      isNull,
      { op: "br_if", depth: 1 },
    ]),
    ...allowed,
    get(at.owner),
    get(at.next),
    get(VALUE),
    call(calls.append),
    ...answer,
    ret,
  ];

  let operand: NeutralInstr[] = [];
  let body: NeutralInstr[];
  switch (access.kind) {
    case "get":
      body = read([...prototype, get(KEY), get(access.receiver), call(access.get)]);
      break;
    case "probe":
      body = read([objectNull(ANY_OBJECT)]);
      break;
    case "set":
      // Set writes to its receiver, which must be the record.
      operand = [get(LAST), objectIs(d.record), eqz, miss, get(LAST), get(OBJECT), same, eqz, miss];
      body = write(
        [n(1)],
        [
          get(at.owner),
          get(at.next),
          get(at.key),
          get(at.hash),
          call(calls.appends),
          ifEmpty<NeutralInstr>(
            [],
            [
              ...proto,
              isNull,
              { op: "br_if", depth: 1 },
              ...proto,
              get(KEY),
              get(VALUE),
              get(LAST),
              call(access.set),
              ret,
            ],
          ),
        ],
      );
      break;
    case "define":
      operand = [get(LAST), { op: "f64.const", value: FULL_DATA_DESCRIPTOR }, { op: "f64.ne" }, miss];
      body = write([], []);
  }
  const keyed: NeutralInstr[] = [
    get(KEY),
    objectIs(d.hashedString),
    eqz,
    miss,
    get(KEY),
    objectAs(d.hashedString),
    tee(at.key),
    hashOf(d),
    tee(at.hash),
    eqz,
    miss,
  ];
  return {
    ...fn,
    locals: [...fn.locals, ...locals],
    body: [block([...guardLiveRecord(d, OBJECT, at.owner), ...operand, ...keyed, ...body]), ...fn.body],
  };
}
