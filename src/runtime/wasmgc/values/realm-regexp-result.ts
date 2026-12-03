// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7715) RegExpBuiltinExec's result (§22.2.7.2 steps 20 onward) from the match `emitRegExpBuiltinExec` leaves:
 * `null` on a miss, else a realm Array whose element i is capture i's substring, or `undefined` where the group did not
 * participate, with `index`, `input` and `groups`. A substring is a view over the flat subject's code units (its
 * length, offset and data), so no unit is copied. `groups` is `undefined`: a program whose literals may name a group
 * holds no `exec` (`ProgramObjects.regexpNamedGroups`).
 */
import type { FuncHandle, Instr, ValType } from "../../../wasm/model/instructions.js";
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { counterLoopInstrs } from "./emit-idioms.js";
import { RE_FIELD_NGROUPS } from "./regexp-carrier-layouts.js";
import type { RegExpBuiltinExecOperands, RegExpBuiltinMatch } from "./regexp-builtin-exec-body.js";

export interface RegExpResultOperands extends Omit<RegExpBuiltinExecOperands, "search"> {
  /** The ToString'd subject as a carrier value: the result's `input`. */
  readonly input: readonly Instr[];
  readonly undefinedValue: readonly Instr[];
  readonly key: (text: string) => readonly Instr[];
  readonly boxNumber: FuncHandle;
  /** The realm's ArrayCreate `(f64) -> array`, its array define and its index key `(i32) -> key`. */
  readonly createArray: FuncHandle;
  readonly defineArray: FuncHandle;
  readonly indexKey: FuncHandle;
}

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const tee = (index: number): Instr => ({ op: "local.tee", index });
const int = (value: number): Instr => ({ op: "i32.const", value });
const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

/** The result of RegExpBuiltinExec as an externref, given the match locals and a local allocator. */
export function regExpExecResult(
  d: RegExpResultOperands,
  { matched, captures }: RegExpBuiltinMatch,
  local: (name: string, type: ValType) => number,
): Instr[] {
  const [array, group, start] = [local("result", EXTERNREF), local("group", I32), local("start", I32)];
  const slot = (offset: number): Instr[] => [
    get(captures),
    get(group),
    int(2),
    { op: "i32.mul" },
    ...(offset ? [int(offset), { op: "i32.add" } as const] : []),
    { op: "array.get", typeIdx: d.words },
  ];
  const subjectField = (fieldIdx: number): Instr[] => [
    get(d.subject),
    { op: "struct.get", typeIdx: d.flatString, fieldIdx },
  ];
  // CreateDataPropertyOrThrow on the fresh array, which cannot fail.
  const define = (key: readonly Instr[], value: readonly Instr[]): Instr[] => [
    get(array),
    ...structuredClone(key),
    ...structuredClone(value),
    { op: "ref.null.extern" },
    { op: "ref.null.extern" },
    { op: "f64.const", value: FULL_DATA_DESCRIPTOR },
    int(1),
    { op: "call", funcIdx: d.defineArray },
    { op: "drop" },
  ];
  const capture: Instr[] = [
    ...slot(0),
    tee(start),
    int(0),
    { op: "i32.lt_s" },
    {
      op: "if",
      blockType: { kind: "val", type: EXTERNREF },
      then: [...structuredClone(d.undefinedValue)],
      else: [
        ...slot(1),
        get(start),
        { op: "i32.sub" },
        ...subjectField(1),
        get(start),
        { op: "i32.add" },
        ...subjectField(2),
        { op: "struct.new", typeIdx: d.flatString },
        { op: "extern.convert_any" },
      ],
    },
  ];
  const groups = (): Instr[] => [get(d.regexp), { op: "struct.get", typeIdx: d.carrier, fieldIdx: RE_FIELD_NGROUPS }];
  return [
    get(matched),
    {
      op: "if",
      blockType: { kind: "val", type: EXTERNREF },
      then: [
        ...groups(),
        { op: "f64.convert_i32_u" },
        { op: "call", funcIdx: d.createArray },
        set(array),
        int(0),
        set(group),
        ...counterLoopInstrs({
          i: group,
          bound: groups(),
          body: define([get(group), { op: "call", funcIdx: d.indexKey }], capture),
        }),
        ...define(d.key("index"), [
          get(captures),
          int(0),
          { op: "array.get", typeIdx: d.words },
          { op: "f64.convert_i32_s" },
          { op: "call", funcIdx: d.boxNumber },
        ]),
        ...define(d.key("input"), d.input),
        ...define(d.key("groups"), d.undefinedValue),
        get(array),
      ],
      else: [{ op: "ref.null.extern" }],
    },
  ];
}
