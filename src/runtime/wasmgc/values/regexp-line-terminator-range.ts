// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, type PlainInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import { entryField, type BuiltinFunctionPropertyOperands } from "./builtin-function-property-bodies.js";
import {
  counterLoopInstrs,
  i32Const as n,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
} from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { maskOwnDataEntryFlags } from "./ordinary-object-descriptor-common.js";
import { RE_FIELD_FLAGS, RE_FIELD_SOURCE } from "./regexp-carrier-layouts.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  type NativeStringLayout,
} from "./string-layouts.js";
import { C_CR, C_LF, C_LS } from "./string-number-grammar.js";

interface BuiltinMethod {
  readonly prototype: number;
  readonly key: readonly NeutralInstr[];
  readonly singleton: number;
}

export interface RegExpLineTerminatorOperands {
  readonly kernel: Pick<
    BuiltinFunctionPropertyOperands,
    "state" | "rootTypeIdx" | "objectTypeIdx" | "entryTypeIdx" | "findOrdinary" | "sameValue"
  >;
  readonly strings: NativeStringLayout;
  readonly flatten: FuncHandle;
  readonly object: number;
  readonly matcher: number;
  readonly matcherField: number;
  readonly lastIndex: readonly NeutralInstr[];
  readonly source: readonly NeutralInstr[];
  readonly test: number;
  readonly exec: BuiltinMethod;
  readonly slice: BuiltinMethod;
}

const miss: NeutralInstr = { op: "br_if", depth: 0 };
const i32 = { kind: "i32" } as const;
const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
const cast = (typeIdx: number): NeutralInstr => ({ op: "object.as", type: typeIdx });
const test = (typeIdx: number): NeutralInstr => ({ op: "object.is", type: typeIdx });
const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });

/** Search the original storage after proving that the omitted slice and match have no observable effects. */
export function buildRegExpLineTerminatorRange(d: RegExpLineTerminatorOperands): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  const kernel = d.kernel;
  const object = kernel.objectTypeIdx;
  const str = d.strings.anyStrTypeIdx;
  const flat = d.strings.nativeStrTypeIdx;
  const units = d.strings.nativeStrDataTypeIdx;
  const ref = (typeIdx: number) => ({ kind: "ref_null" as const, typeIdx });
  const { at, locals } = localSlotTable(6, {
    raw: { name: "value", type: { kind: "anyref" } },
    regexp: { name: "regexp", type: ref(d.object) },
    receiver: { name: "receiver", type: ref(object) },
    entry: { name: "property", type: ref(kernel.entryTypeIdx) },
    matcher: { name: "matcher", type: ref(d.matcher) },
    subject: { name: "subject", type: ref(str) },
    flat: { name: "view", type: ref(flat) },
    units: { name: "codeUnits", type: ref(units) },
    offset: { name: "viewOffset", type: i32 },
    len: { name: "viewLength", type: i32 },
    start: { name: "start", type: i32 },
    end: { name: "end", type: i32 },
    unit: { name: "unit", type: i32 },
  });
  const guard = (value: readonly NeutralInstr[], typeIdx: number): NeutralInstr[] => [
    ...value,
    tee(at.raw),
    test(typeIdx),
    { op: "i32.eqz" },
    miss,
    get(at.raw),
    cast(typeIdx),
  ];
  const prototype = (global: number): NeutralInstr[] => [
    { op: "global.get", index: global },
    { op: "value.to_object" },
    cast(object),
  ];
  const find = (owner: readonly NeutralInstr[], key: readonly NeutralInstr[]): NeutralInstr[] => [
    ...owner,
    ...key,
    call(kernel.findOrdinary),
  ];
  const objectAt = (local: number): NeutralInstr[] => [get(local), { op: "object.non_null" }];
  const ownData = (owner: readonly NeutralInstr[], key: readonly NeutralInstr[]): NeutralInstr[] => [
    ...find(owner, key),
    tee(at.entry),
    { op: "object.is_null" },
    miss,
    ...maskOwnDataEntryFlags(kernel.entryTypeIdx, at.entry),
    miss,
    ...entryField(kernel, at.entry, PROP_ENTRY_FIELD.value),
  ];
  const equal = (): NeutralInstr[] => [call(kernel.sameValue), { op: "i32.eqz" }, miss];
  // The initializer guard establishes these live singleton slots. A closure reference is its identity.
  const checkBuiltin = (value: readonly NeutralInstr[], singleton: number): NeutralInstr[] => [
    ...guard(value, kernel.rootTypeIdx),
    { op: "global.get", index: singleton },
    { op: "object.same" },
    { op: "i32.eqz" },
    miss,
  ];
  const builtin = (method: BuiltinMethod): NeutralInstr[] =>
    checkBuiltin(ownData(prototype(method.prototype), method.key), method.singleton);
  const bound = (key: number, slot: number): NeutralInstr[] => [
    ...guard(ownData(objectAt(at.receiver), [get(key)]), SMALL_INTEGER),
    { op: "integer.unbox" },
    tee(slot),
    get(at.len),
    { op: "i32.gt_u" },
    miss,
  ];
  const scan = counterLoopInstrs({
    i: at.start,
    bound: [get(at.end)],
    body: [
      get(at.units),
      get(at.offset),
      get(at.start),
      { op: "i32.add" },
      { op: "sequence.get_unsigned", type: units },
      tee(at.unit),
      n(C_LF),
      { op: "i32.eq" },
      get(at.unit),
      n(C_CR),
      { op: "i32.eq" },
      { op: "i32.or" },
      get(at.unit),
      // U+2028 and U+2029 differ only in their lowest bit.
      n(-2),
      { op: "i32.and" },
      n(C_LS),
      { op: "i32.eq" },
      { op: "i32.or" },
      { op: "if", blockType: { kind: "empty" }, then: [n(1), { op: "return" }] },
    ],
  });
  const guards: NeutralInstr[] = [
    { op: "global.get", index: kernel.state },
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    ...checkBuiltin([get(1), { op: "value.to_object" }], d.test),
    ...guard([get(0), { op: "value.to_object" }], d.object),
    tee(at.regexp),
    field(d.object, d.matcherField),
    tee(at.matcher),
    field(d.matcher, RE_FIELD_FLAGS),
    miss,
    get(at.matcher),
    field(d.matcher, RE_FIELD_SOURCE),
    { op: "value.from_object" },
    ...d.source,
    ...equal(),
    ...guard([get(2), { op: "value.to_object" }], object),
    tee(at.receiver),
    field(object, OBJECT_FIELD.flags),
    miss,
    ...guard(ownData(objectAt(at.receiver), [get(3)]), str),
    tee(at.subject),
    field(str, NATIVE_STR_FIELD_LEN),
    tee(at.len),
    n(0),
    { op: "i32.lt_s" },
    miss,
    ...builtin(d.slice),
    ...bound(4, at.start),
    ...bound(5, at.end),
    // A native primitive slice has no user effects. Its string result needs no ToString work in RegExp.test.
    get(at.regexp),
    field(object, OBJECT_FIELD.proto),
    ...prototype(d.exec.prototype),
    { op: "object.same" },
    { op: "i32.eqz" },
    miss,
    ...find(objectAt(at.regexp), d.exec.key),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    miss,
    ...builtin(d.exec),
    // RegExpBuiltinExec still converts lastIndex on a non-global, non-sticky matcher.
    ...ownData(objectAt(at.regexp), d.lastIndex),
    test(SMALL_INTEGER),
    { op: "i32.eqz" },
    miss,
  ];
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...guards,
          get(at.start),
          get(at.end),
          { op: "i32.ge_u" },
          { op: "if", blockType: { kind: "empty" }, then: [n(0), { op: "return" }] },
          ...objectAt(at.subject),
          call(d.flatten),
          tee(at.flat),
          field(flat, NATIVE_STR_FIELD_OFF),
          set(at.offset),
          get(at.flat),
          field(flat, NATIVE_STR_FIELD_DATA),
          set(at.units),
          ...scan,
          n(0),
          { op: "return" },
        ],
      },
      n(-1),
    ],
  };
}
