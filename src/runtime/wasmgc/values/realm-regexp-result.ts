// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7715) RegExpBuiltinExec's result (§22.2.7.2 steps 20 onward) from the match `emitRegExpBuiltinExec` leaves:
 * `null` on a miss, else a realm Array whose element i is capture i's substring, or `undefined` where the group did not
 * participate, with `index`, `input` and `groups`. A substring is a view over the flat subject's code units (its
 * length, offset and data). A named result has a fresh null-prototype groups object, and an unnamed one has undefined.
 * (#8903) A RegExp with the `d` flag also gets `indices` (MakeMatchIndicesIndexPairArray, §22.2.7.8): an Array of the
 * same shape whose element is a capture's `[start, end]`.
 */
import type { FuncHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { appendToFreshArray, type FreshArrayAppend } from "./dense-array-bodies.js";
import { RE_FLAG_D } from "../../contracts/regexp-bytecode.js";
import {
  counterLoopInstrs,
  i32Const as int,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "./emit-idioms.js";
import { createArrayDataProperty } from "./realm-array-bodies.js";
import { RE_FIELD_NGROUPS } from "./regexp-carrier-layouts.js";
import { regExpFlagSet } from "./regexp-shared-instrs.js";
import { namedRegExpCaptures } from "./regexp-named-captures.js";
import type { RegExpBuiltinExecOperands, RegExpBuiltinMatch } from "./regexp-test-body.js";

export interface RegExpResultOperands extends Omit<RegExpBuiltinExecOperands, "search"> {
  /** The ToString'd subject as a carrier value: the result's `input`. */
  readonly input: readonly NeutralInstr[];
  readonly undefinedValue: readonly NeutralInstr[];
  readonly key: (text: string) => readonly NeutralInstr[];
  readonly boxNumber: FuncHandle;
  /** The realm's ArrayCreate `(f64) -> array` and its array define. */
  readonly createArray: FuncHandle;
  readonly defineArray: FuncHandle;
  readonly arrays: FreshArrayAppend;
  readonly createNull: FuncHandle;
  readonly defineData: FuncHandle;
  readonly units: number;
  /** (#8903) The program may observe the `indices` of a RegExp with the `d` flag. */
  readonly indices: boolean;
}

type AllocateLocal = (name: string, type: ValType) => number;

const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

/** The operands and locals the values of one match are built from; `group` is the capture's number. */
interface MatchValues {
  readonly d: RegExpResultOperands;
  readonly captures: number;
  readonly group: number;
  readonly start: number;
  readonly local: AllocateLocal;
}

/** Offset `offset` (0 its start, 1 its end) of the capture `group`. */
const slot = ({ d, captures, group }: MatchValues, offset: 0 | 1): NeutralInstr[] => [
  get(captures),
  get(group),
  int(2),
  { op: "i32.mul" },
  ...(offset ? [int(offset), { op: "i32.add" } as const] : []),
  { op: "sequence.get", type: d.words },
];

/** `value` of the capture `group`, whose start is in `start`, or `undefined` where it did not participate. */
const captured = (m: MatchValues, value: readonly NeutralInstr[]): NeutralInstr[] => [
  ...slot(m, 0),
  tee(m.start),
  int(0),
  { op: "i32.lt_s" },
  {
    op: "if",
    blockType: { kind: "val", type: EXTERNREF },
    then: [...structuredClone(m.d.undefinedValue)],
    else: [...value],
  },
];

/** The capture's substring. */
function substring(m: MatchValues): NeutralInstr[] {
  const { d, start } = m;
  const subjectField = (fieldIdx: number): NeutralInstr[] => [
    get(d.subject),
    { op: "record.get", type: d.flatString, field: fieldIdx },
  ];
  return [
    ...slot(m, 1),
    get(start),
    { op: "i32.sub" },
    ...subjectField(1),
    get(start),
    { op: "i32.add" },
    ...subjectField(2),
    { op: "record.new", type: d.flatString },
    { op: "value.from_object" },
  ];
}

const boxedInt = (d: RegExpResultOperands, value: readonly NeutralInstr[]): NeutralInstr[] => [
  ...value,
  { op: "f64.convert_i32_s" },
  { op: "call", funcIdx: d.boxNumber },
];

/** GetMatchIndexPair (§22.2.7.7): the capture's `[start, end]`, a fresh Array. */
function indexPair(m: MatchValues): NeutralInstr[] {
  const { d, start, local } = m;
  const pair = local("index-pair", EXTERNREF);
  return [
    { op: "f64.const", value: 2 },
    { op: "call", funcIdx: d.createArray },
    set(pair),
    ...appendToFreshArray(d.arrays, [get(pair)], boxedInt(d, [get(start)])),
    ...appendToFreshArray(d.arrays, [get(pair)], boxedInt(d, slot(m, 1))),
    get(pair),
  ];
}

const define = (d: RegExpResultOperands, array: number, name: string, value: readonly NeutralInstr[]): NeutralInstr[] =>
  createArrayDataProperty(d.defineArray, [get(array)], structuredClone(d.key(name)), structuredClone(value));

/** A fresh Array into `array` whose element i is `value` of capture i; {@link define} adds its named properties. */
function capturesArray(m: MatchValues, array: number, value: readonly NeutralInstr[]): NeutralInstr[] {
  const { d, group } = m;
  const groups = (): NeutralInstr[] => [get(d.regexp), { op: "record.get", type: d.carrier, field: RE_FIELD_NGROUPS }];
  return [
    ...groups(),
    { op: "f64.convert_i32_u" },
    { op: "call", funcIdx: d.createArray },
    set(array),
    int(0),
    set(group),
    ...counterLoopInstrs({
      i: group,
      bound: groups(),
      body: appendToFreshArray(d.arrays, [get(array)], structuredClone(value)),
    }),
  ];
}

/** The `indices` of the result `array`, where the RegExp has the `d` flag. */
function defineIndices(m: MatchValues, array: number): NeutralInstr[] {
  const { d, group, local } = m;
  const indices = local("indices", EXTERNREF);
  const pair = captured(m, indexPair(m));
  return [
    ...regExpFlagSet(d.regexp, d.carrier, RE_FLAG_D),
    ifEmpty([
      ...capturesArray(m, indices, pair),
      ...define(d, indices, "groups", namedRegExpCaptures(d, group, structuredClone(pair), local)),
      ...define(d, array, "indices", [get(indices)]),
    ]),
  ];
}

/** The result of RegExpBuiltinExec as an externref, given the match locals and a local allocator. */
export function regExpExecResult(
  d: RegExpResultOperands,
  { matched, captures }: RegExpBuiltinMatch,
  local: AllocateLocal,
): NeutralInstr[] {
  const [array, group, start] = [local("result", EXTERNREF), local("group", I32), local("start", I32)];
  const m: MatchValues = { d, captures, group, start, local };
  const capture = captured(m, substring(m));
  const names = namedRegExpCaptures(d, group, capture, local);
  return [
    get(matched),
    {
      op: "if",
      blockType: { kind: "val", type: EXTERNREF },
      then: [
        ...capturesArray(m, array, capture),
        ...define(d, array, "index", boxedInt(d, [get(captures), int(0), { op: "sequence.get", type: d.words }])),
        ...define(d, array, "input", d.input),
        ...define(d, array, "groups", names),
        ...(d.indices ? defineIndices(m, array) : []),
        get(array),
      ],
      else: [{ op: "value.null" }],
    },
  ];
}
