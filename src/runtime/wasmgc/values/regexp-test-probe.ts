// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import { BUILTIN_GUARDED_FLAG, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { i32Const as n, localGet as get, localSlotTable, localTee as tee } from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { maskOwnDataEntryFlags } from "./ordinary-object-descriptor-common.js";
import { I31_HEAP_TYPE } from "./prototype-receiver-bodies.js";
import { RE_FIELD_FLAGS, RE_FIELD_PROG } from "./regexp-carrier-layouts.js";
import { hasIndexedAlternativeProgram } from "./regexp-indexed-alternatives.js";
import { nativeStrField, NATIVE_STR_FIELD_DATA, NATIVE_STR_FIELD_OFF, NATIVE_STR_FIELD_LEN } from "./string-layouts.js";
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";

interface RegExpTestProbeOperands {
  readonly state: number;
  readonly objectTypeIdx: number;
  readonly entryTypeIdx: number;
  readonly regexpType: number;
  readonly stringType: number;
  readonly regexpPrototype: number;
  readonly findOrdinary: FuncHandle;
  readonly match: FuncHandle;
  readonly indexed?: {
    readonly matcherField: number;
    readonly carrier: number;
    readonly words: number;
    readonly flatString: number;
    readonly test: FuncHandle;
  };
  readonly lastIndex: readonly Instr[];
}

/** Before the source Get, only a fully seeded, unchanged same-realm prototype
 * and a branded receiver with no extra own property prove the original test. */
export function buildRegExpTestProbe(d: RegExpTestProbeOperands): { locals: LocalDef[]; body: Instr[] } {
  const ref = (typeIdx: number) => ({ kind: "ref_null" as const, typeIdx });
  const { at, locals } = localSlotTable(2, {
    regexp: { name: "regexp", type: ref(d.regexpType) },
    prototype: { name: "prototype", type: ref(d.objectTypeIdx) },
    entry: { name: "lastIndexEntry", type: ref(d.entryTypeIdx) },
    index: { name: "lastIndex", type: { kind: "anyref" } },
  });
  const external = (index: number): Instr[] => [get(index), { op: "any.convert_extern" }];
  const field = (typeIdx: number, fieldIdx: number): Instr => ({ op: "struct.get", typeIdx, fieldIdx });
  const eqz = { op: "i32.eqz" } as const;
  const miss: Instr = { op: "br_if", depth: 0 };
  function indexedTest(i: NonNullable<RegExpTestProbeOperands["indexed"]>): Instr {
    const extra = localSlotTable(2 + locals.length, {
      matcher: { name: "matcher", type: ref(i.carrier) },
      program: { name: "program", type: ref(i.words) },
      subject: { name: "subject", type: ref(i.flatString) },
    });
    locals.push(...extra.locals);
    const { matcher, program, subject } = extra.at;
    // The outer probe already established an inert lastIndex. A flagless
    // anchored test always starts at zero and never writes it. Rope strings
    // and other programs continue through the ordinary flatten/search path.
    return {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        ...external(1),
        { op: "ref.test", typeIdx: i.flatString },
        eqz,
        miss,
        get(at.regexp),
        field(d.regexpType, i.matcherField),
        tee(matcher),
        field(i.carrier, RE_FIELD_FLAGS),
        miss,
        get(matcher),
        field(i.carrier, RE_FIELD_PROG),
        { op: "local.set", index: program },
        ...hasIndexedAlternativeProgram(i.words, program),
        eqz,
        miss,
        ...external(1),
        { op: "ref.cast", typeIdx: i.flatString },
        { op: "local.set", index: subject },
        get(program),
        { op: "ref.as_non_null" },
        ...nativeStrField(subject, i.flatString, NATIVE_STR_FIELD_DATA),
        ...nativeStrField(subject, i.flatString, NATIVE_STR_FIELD_OFF),
        ...nativeStrField(subject, i.flatString, NATIVE_STR_FIELD_LEN),
        { op: "call", funcIdx: i.test },
        { op: "return" },
      ],
    };
  }
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          { op: "global.get", index: d.state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          ...external(0),
          { op: "ref.test", typeIdx: d.regexpType },
          eqz,
          miss,
          ...external(1),
          { op: "ref.test", typeIdx: d.stringType },
          eqz,
          miss,
          ...external(0),
          { op: "ref.cast", typeIdx: d.regexpType },
          tee(at.regexp),
          field(d.objectTypeIdx, OBJECT_FIELD.flags),
          n(BUILTIN_IDENTITY_ONLY_FLAG),
          { op: "i32.and" },
          miss,
          get(at.regexp),
          field(d.objectTypeIdx, OBJECT_FIELD.proto),
          tee(at.prototype),
          { op: "ref.is_null" },
          miss,
          get(at.prototype),
          { op: "global.get", index: d.regexpPrototype },
          { op: "any.convert_extern" },
          { op: "ref.cast", typeIdx: d.objectTypeIdx },
          { op: "ref.eq" },
          eqz,
          miss,
          get(at.prototype),
          field(d.objectTypeIdx, OBJECT_FIELD.flags),
          n(BUILTIN_GUARDED_FLAG),
          { op: "i32.and" },
          eqz,
          miss,
          get(at.regexp),
          field(d.objectTypeIdx, OBJECT_FIELD.count),
          n(1),
          { op: "i32.ne" },
          miss,
          get(at.regexp),
          { op: "ref.as_non_null" },
          ...d.lastIndex,
          { op: "call", funcIdx: d.findOrdinary },
          tee(at.entry),
          { op: "ref.is_null" },
          miss,
          ...maskOwnDataEntryFlags(d.entryTypeIdx, at.entry),
          miss,
          get(at.entry),
          field(d.entryTypeIdx, PROP_ENTRY_FIELD.value),
          tee(at.index),
          { op: "ref.test", typeIdx: I31_HEAP_TYPE },
          eqz,
          miss,
          ...(d.indexed ? [indexedTest(d.indexed)] : []),
          get(0),
          get(1),
          get(at.index),
          { op: "ref.cast", typeIdx: I31_HEAP_TYPE },
          { op: "i31.get_s" },
          { op: "f64.convert_i32_s" },
          { op: "call", funcIdx: d.match },
          { op: "return" },
        ],
      },
      n(-1),
    ],
  };
}
