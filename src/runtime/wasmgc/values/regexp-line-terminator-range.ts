// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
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
import { I31_HEAP_TYPE } from "./prototype-receiver-bodies.js";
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
  readonly key: readonly Instr[];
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
  readonly lastIndex: readonly Instr[];
  readonly source: readonly Instr[];
  readonly test: number;
  readonly exec: BuiltinMethod;
  readonly slice: BuiltinMethod;
}

const miss: Instr = { op: "br_if", depth: 0 };
const i32 = { kind: "i32" } as const;
const field = (typeIdx: number, fieldIdx: number): Instr => ({ op: "struct.get", typeIdx, fieldIdx });
const cast = (typeIdx: number): Instr => ({ op: "ref.cast", typeIdx });
const test = (typeIdx: number): Instr => ({ op: "ref.test", typeIdx });
const call = (funcIdx: FuncHandle): Instr => ({ op: "call", funcIdx });

/** Search the original storage after proving that the omitted slice and match have no observable effects. */
export function buildRegExpLineTerminatorRange(d: RegExpLineTerminatorOperands): { locals: LocalDef[]; body: Instr[] } {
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
  const guard = (value: readonly Instr[], typeIdx: number): Instr[] => [
    ...value,
    tee(at.raw),
    test(typeIdx),
    { op: "i32.eqz" },
    miss,
    get(at.raw),
    cast(typeIdx),
  ];
  const prototype = (global: number): Instr[] => [
    { op: "global.get", index: global },
    { op: "any.convert_extern" },
    cast(object),
  ];
  const find = (owner: readonly Instr[], key: readonly Instr[]): Instr[] => [
    ...owner,
    ...key,
    call(kernel.findOrdinary),
  ];
  const objectAt = (local: number): Instr[] => [get(local), { op: "ref.as_non_null" }];
  const ownData = (owner: readonly Instr[], key: readonly Instr[]): Instr[] => [
    ...find(owner, key),
    tee(at.entry),
    { op: "ref.is_null" },
    miss,
    ...maskOwnDataEntryFlags(kernel.entryTypeIdx, at.entry),
    miss,
    ...entryField(kernel, at.entry, PROP_ENTRY_FIELD.value),
  ];
  const equal = (): Instr[] => [call(kernel.sameValue), { op: "i32.eqz" }, miss];
  // The initializer guard establishes these live singleton slots. A closure reference is its identity.
  const checkBuiltin = (value: readonly Instr[], singleton: number): Instr[] => [
    ...guard(value, kernel.rootTypeIdx),
    { op: "global.get", index: singleton },
    { op: "ref.eq" },
    { op: "i32.eqz" },
    miss,
  ];
  const builtin = (method: BuiltinMethod): Instr[] =>
    checkBuiltin(ownData(prototype(method.prototype), method.key), method.singleton);
  const bound = (key: number, slot: number): Instr[] => [
    ...guard(ownData(objectAt(at.receiver), [get(key)]), I31_HEAP_TYPE),
    { op: "i31.get_s" },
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
      { op: "array.get_u", typeIdx: units },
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
  const guards: Instr[] = [
    { op: "global.get", index: kernel.state },
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    ...checkBuiltin([get(1), { op: "any.convert_extern" }], d.test),
    ...guard([get(0), { op: "any.convert_extern" }], d.object),
    tee(at.regexp),
    field(d.object, d.matcherField),
    tee(at.matcher),
    field(d.matcher, RE_FIELD_FLAGS),
    miss,
    get(at.matcher),
    field(d.matcher, RE_FIELD_SOURCE),
    { op: "extern.convert_any" },
    ...d.source,
    ...equal(),
    ...guard([get(2), { op: "any.convert_extern" }], object),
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
    { op: "ref.eq" },
    { op: "i32.eqz" },
    miss,
    ...find(objectAt(at.regexp), d.exec.key),
    { op: "ref.is_null" },
    { op: "i32.eqz" },
    miss,
    ...builtin(d.exec),
    // RegExpBuiltinExec still converts lastIndex on a non-global, non-sticky matcher.
    ...ownData(objectAt(at.regexp), d.lastIndex),
    test(I31_HEAP_TYPE),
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
