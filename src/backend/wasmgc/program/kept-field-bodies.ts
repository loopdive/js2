// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9698) The functions that read and store a field whose property entries the record keeps (`kept-field-entries.ts`). */
import {
  globalGet,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  nullableRef,
  objectNull,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { maskOwnDataEntryFlags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { checkedMap } from "./literal-field-tests.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

/** A field of a record that holds an object, and the field that keeps the object's entry of a key. */
export interface Holder {
  readonly type: number;
  readonly field: number;
  readonly entries: ReadonlyMap<number, number>;
}

type Body = Pick<WasmFunction<NeutralInstr>, "name" | "body"> & {
  readonly signature: FuncTypeDef;
  readonly locals: readonly ValType[];
};

const anyref: ValType = { kind: "anyref" };
const i32: ValType = { kind: "i32" };
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });

/** Leaves the function where the value in `local` is a boolean, else converts it to one. */
const truthOf = ({ boolean, truth }: NonNullable<NativeReceiverSlots["fieldTest"]>, local: number): NeutralInstr[] => [
  tee(local),
  { op: "object.is", type: boolean },
  ifEmpty([get(local), { op: "object.as", type: boolean }, recordGet(boolean, 0), { op: "return" }]),
  get(local),
  { op: "call", funcIdx: truth },
];

/** `(record, site)`: the value of the property `key`, or its truth, from the kept entry; else as `reader` answers. */
export function keptFieldReader(
  s: NativeReceiverSlots,
  { type, field, entries }: Holder,
  key: number,
  reader: { readonly target: number; readonly signature: FuncTypeDef },
): Body {
  const slot = entries.get(key)!;
  const isTest = reader.signature.results[0]!.kind === "i32";
  const takesHashedKey = reader.signature.params[1]!.kind !== "anyref";
  const [ENTRY, VALUE, MAP] = [2, 3, 4];
  const load: NeutralInstr[] = [
    get(0),
    recordGet(type, slot),
    tee(VALUE),
    { op: "object.is_null" },
    miss,
    get(VALUE),
    { op: "object.as", type: s.propEntry },
    set(ENTRY),
    ...maskOwnDataEntryFlags(s.propEntry, ENTRY),
    miss,
    get(ENTRY),
    recordGet(s.propEntry, PROP_ENTRY_FIELD.value),
    ...(isTest ? truthOf(s.fieldTest!, VALUE) : []),
    { op: "return" },
  ];
  const keep: NeutralInstr[] = [
    get(ENTRY),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    miss,
    get(0),
    recordGet(type, field),
    set(VALUE),
    ...checkedMap(s, VALUE, MAP),
    get(0),
    get(VALUE),
    { op: "object.as", type: s.object },
    globalGet(key),
    { op: "call", funcIdx: s.findOwn },
    { op: "record.set", type, field: slot },
  ];
  const ordinary: NeutralInstr[] = [
    get(0),
    recordGet(type, field),
    globalGet(key),
    ...(takesHashedKey ? [{ op: "object.as", type: s.hashedString } as const] : []),
    get(1),
    { op: "call", funcIdx: reader.target },
  ];
  return {
    name: isTest ? "__test_kept_field" : "__read_kept_field",
    signature: { kind: "func", params: [nullableRef(type), i32], results: [isTest ? i32 : anyref] },
    locals: [nullableRef(s.propEntry), anyref, nullableRef(s.propMap)],
    body: [block(load), block(keep), ...ordinary],
  };
}

/** `(record, object)`: stores the object of the type `value`, and forgets the entries of the one before. */
export const keptFieldSetter = (
  { propEntry }: NativeReceiverSlots,
  { type, field, entries }: Holder,
  value: ValType,
): Body => ({
  name: "__set_kept_field",
  signature: { kind: "func", params: [nullableRef(type), value], results: [] },
  locals: [],
  body: [
    get(0),
    get(1),
    { op: "record.set", type, field },
    ...[...entries.values()].flatMap((slot): NeutralInstr[] => [
      get(0),
      objectNull(propEntry),
      { op: "record.set", type, field: slot },
    ]),
  ],
});
