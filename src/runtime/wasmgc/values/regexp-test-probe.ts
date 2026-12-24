// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import { BUILTIN_GUARDED_FLAG, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { i32Const as n, localGet as get, localSlotTable, localTee as tee } from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { maskOwnDataEntryFlags } from "./ordinary-object-descriptor-common.js";
import { RE_FIELD_FLAGS, RE_FIELD_PROG } from "./regexp-carrier-layouts.js";
import { hasIndexedAlternativeProgram } from "./regexp-indexed-alternatives.js";
import { NATIVE_STR_FIELD_DATA, NATIVE_STR_FIELD_OFF, NATIVE_STR_FIELD_LEN } from "./string-layouts.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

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
  readonly lastIndex: readonly NeutralInstr[];
}

/** Before the source Get, only a fully seeded, unchanged same-realm prototype
 * and a branded receiver with no extra own property prove the original test. */
export function buildRegExpTestProbe(d: RegExpTestProbeOperands): { locals: LocalDef[]; body: NeutralInstr[] } {
  const ref = (typeIdx: number) => ({ kind: "ref_null" as const, typeIdx });
  const { at, locals } = localSlotTable(2, {
    regexp: { name: "regexp", type: ref(d.regexpType) },
    prototype: { name: "prototype", type: ref(d.objectTypeIdx) },
    entry: { name: "lastIndexEntry", type: ref(d.entryTypeIdx) },
    index: { name: "lastIndex", type: { kind: "anyref" } },
  });
  const external = (index: number): NeutralInstr[] => [get(index), { op: "value.to_object" }];
  const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
    op: "record.get",
    type: typeIdx,
    field: fieldIdx,
  });
  const eqz = { op: "i32.eqz" } as const;
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  function indexedTest(i: NonNullable<RegExpTestProbeOperands["indexed"]>): NeutralInstr {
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
        { op: "object.is", type: i.flatString },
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
        { op: "object.as", type: i.flatString },
        { op: "local.set", index: subject },
        get(program),
        { op: "object.non_null" },
        get(subject),
        field(i.flatString, NATIVE_STR_FIELD_DATA),
        get(subject),
        field(i.flatString, NATIVE_STR_FIELD_OFF),
        get(subject),
        field(i.flatString, NATIVE_STR_FIELD_LEN),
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
          { op: "object.is", type: d.regexpType },
          eqz,
          miss,
          ...external(1),
          { op: "object.is", type: d.stringType },
          eqz,
          miss,
          ...external(0),
          { op: "object.as", type: d.regexpType },
          tee(at.regexp),
          field(d.objectTypeIdx, OBJECT_FIELD.flags),
          n(BUILTIN_IDENTITY_ONLY_FLAG),
          { op: "i32.and" },
          miss,
          get(at.regexp),
          field(d.objectTypeIdx, OBJECT_FIELD.proto),
          tee(at.prototype),
          { op: "object.is_null" },
          miss,
          get(at.prototype),
          { op: "global.get", index: d.regexpPrototype },
          { op: "value.to_object" },
          { op: "object.as", type: d.objectTypeIdx },
          { op: "object.same" },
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
          { op: "object.non_null" },
          ...d.lastIndex,
          { op: "call", funcIdx: d.findOrdinary },
          tee(at.entry),
          { op: "object.is_null" },
          miss,
          ...maskOwnDataEntryFlags(d.entryTypeIdx, at.entry),
          miss,
          get(at.entry),
          field(d.entryTypeIdx, PROP_ENTRY_FIELD.value),
          tee(at.index),
          { op: "object.is", type: SMALL_INTEGER },
          eqz,
          miss,
          ...(d.indexed ? [indexedTest(d.indexed)] : []),
          get(0),
          get(1),
          get(at.index),
          { op: "object.as", type: SMALL_INTEGER },
          { op: "integer.unbox" },
          { op: "f64.convert_i32_s" },
          { op: "call", funcIdx: d.match },
          { op: "return" },
        ],
      },
      n(-1),
    ],
  };
}
