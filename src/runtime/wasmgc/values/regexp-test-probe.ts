// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { i32Const as n, i32Local, ifEmpty, localGet as get, localSlotTable, localTee as tee } from "./emit-idioms.js";
import { PROP_ENTRY_FIELD } from "./object-layouts.js";
import { maskOwnDataEntryFlags } from "./ordinary-object-descriptor-common.js";
import { RE_FIELD_FLAGS, RE_FIELD_PROG } from "./regexp-carrier-layouts.js";
import { hasIndexedAlternativeProgram } from "./regexp-indexed-alternatives.js";
import type { RegExpMatchLocals } from "./regexp-legacy-bodies.js";
import { ownProtocol, type OwnProtocolOperands, protocolLocals } from "./regexp-own-protocol.js";
import {
  HASHED_STRING_HASH_FIELD,
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_OFF,
  NATIVE_STR_FIELD_LEN,
} from "./string-layouts.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

export interface RegExpStartOperands extends OwnProtocolOperands {
  readonly entryTypeIdx: number;
  readonly stringType: number;
  readonly findOrdinary: FuncHandle;
  readonly lastIndex: readonly NeutralInstr[];
}
interface RegExpTestProbeOperands extends RegExpStartOperands {
  /** The first operand is known to be a RegExp with the protocol of the realm and a number as `lastIndex`. */
  readonly isPlain: boolean;
  readonly match: FuncHandle;
  readonly indexed?: {
    readonly matcherField: number;
    readonly carrier: number;
    readonly words: number;
    readonly flatString: number;
    readonly hashedString: number;
    readonly test: FuncHandle;
    /** (#9545) Records a match. */
    readonly record?: (match: RegExpMatchLocals) => readonly NeutralInstr[];
  };
}
export interface Body {
  locals: LocalDef[];
  body: NeutralInstr[];
}

const ref = (typeIdx: number) => ({ kind: "ref_null" as const, typeIdx });
const external = (index: number): NeutralInstr[] => [get(index), { op: "value.to_object" }];
const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
const eqz = { op: "i32.eqz" } as const;
/** Leaves the block that `hit` ends with a return. */
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const unlessMissed = (hit: NeutralInstr[]): NeutralInstr => ({
  op: "block",
  blockType: { kind: "empty" },
  body: [...hit, { op: "return" }],
});

/** Then misses unless the second operand is a string and `lastIndex`, which goes to `at.index`, a small integer. */
const inertLastIndex = (
  d: RegExpStartOperands,
  at: { regexp: number; entry: number; index: number },
): NeutralInstr[] => [
  ...external(1),
  { op: "object.is", type: d.stringType },
  eqz,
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
];

function startTable(d: RegExpStartOperands) {
  const { at, locals } = localSlotTable(2, {
    ...protocolLocals(d),
    entry: { name: "lastIndexEntry", type: ref(d.entryTypeIdx) },
    index: { name: "lastIndex", type: { kind: "anyref" } },
  });
  const start: NeutralInstr[] = [get(at.index), { op: "object.as", type: SMALL_INTEGER }, { op: "integer.unbox" }];
  return { at, locals, checks: [...ownProtocol(d, at), ...inertLastIndex(d, at)], start };
}

/**
 * (#9204) The realm's own `test` or `exec`, which the second operand picks from `methods`, where a [[Get]] of it on the
 * first operand would answer that and run no user code; else `null`.
 */
export function buildOwnRegExpMethod(d: OwnProtocolOperands, [test, exec]: readonly [number, number]): Body {
  const { at, locals } = localSlotTable(2, protocolLocals(d));
  return {
    locals,
    body: [
      unlessMissed([
        ...ownProtocol(d, at),
        get(1),
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "externref" } },
          then: [{ op: "global.get", index: exec }, { op: "value.from_object" }],
          else: [{ op: "global.get", index: test }, { op: "value.from_object" }],
        },
      ]),
      { op: "value.null" },
    ],
  };
}

/** (#9204) Where the realm's own `exec` of the first operand begins to search the second one; -1 for any other call. */
export function buildRegExpStart(d: RegExpStartOperands): Body {
  const { locals, checks, start } = startTable(d);
  return { locals, body: [unlessMissed([...checks, ...start]), n(-1)] };
}

/** The realm's own `test` of the first operand over the second one, 0 or 1; -1 for any other call. */
export function buildRegExpTestProbe(d: RegExpTestProbeOperands): Body {
  const { at, locals, checks, start } = startTable(d);
  function indexedTest(i: NonNullable<RegExpTestProbeOperands["indexed"]>): NeutralInstr {
    const extra = localSlotTable(2 + locals.length, {
      matcher: { name: "matcher", type: ref(i.carrier) },
      program: { name: "program", type: ref(i.words) },
      subject: { name: "subject", type: ref(i.flatString) },
      hash: i32Local("matchedHash"),
    });
    locals.push(...extra.locals);
    const { matcher, program, subject, hash } = extra.at;
    // The private matcher returns the stored name hash only after an exact match.
    // Its high bit would signal a probe miss, so expose only zero or one.
    const cache: NeutralInstr[] =
      i.hashedString < 0
        ? []
        : [
            get(subject),
            { op: "object.is", type: i.hashedString },
            ifEmpty([
              get(subject),
              { op: "object.as", type: i.hashedString },
              get(hash),
              { op: "record.set", type: i.hashedString, field: HASHED_STRING_HASH_FIELD },
            ]),
          ];
    // The outer probe already established an inert lastIndex. A flagless
    // anchored test always starts at zero and never writes it. Rope strings
    // and other programs continue through the ordinary flatten/search path.
    return unlessMissed([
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
      tee(hash),
      ifEmpty([...cache, ...(i.record?.({ matcher, subject, start: [n(0)] }) ?? []), n(1), { op: "return" }]),
      n(0),
    ]);
  }
  const indexed = d.indexed ? [indexedTest(d.indexed)] : [];
  const known = (): NeutralInstr[] => [
    ...external(0),
    { op: "object.as", type: d.regexpType },
    { op: "local.set", index: at.regexp },
    ...indexed,
  ];
  // A plain RegExp needs the checks only for where another search than the indexed one begins.
  const [before, after] = d.isPlain ? [known(), []] : [[], indexed];
  return {
    locals,
    body: [
      ...before,
      unlessMissed([
        ...checks,
        ...after,
        get(0),
        get(1),
        ...start,
        { op: "f64.convert_i32_s" },
        { op: "call", funcIdx: d.match },
      ]),
      n(-1),
    ],
  };
}
