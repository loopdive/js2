// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7715) RegExpBuiltinExec's result (§22.2.7.2 steps 20 onward) from the match `emitRegExpBuiltinExec` leaves:
 * `null` on a miss, else a realm Array whose element i is capture i's substring, or `undefined` where the group did not
 * participate, with `index`, `input` and `groups`. A substring is a view over the flat subject's code units (its
 * length, offset and data). A named result has a fresh null-prototype groups object, and an unnamed one has undefined.
 */
import type { FuncHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { DenseArrayOperations, FirstProperty } from "./dense-array-bodies.js";
import {
  counterLoopInstrs,
  i32Const as int,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "./emit-idioms.js";
import { createArrayDataProperty } from "./realm-array-bodies.js";
import { regExpFlagSet } from "./regexp-shared-instrs.js";
import { RE_FLAG_D } from "../../contracts/regexp-bytecode.js";
import { RE_FIELD_NGROUPS } from "./regexp-carrier-layouts.js";
import { regExpCaptureNames } from "./regexp-named-captures.js";
import { regExpMatchIndices } from "./regexp-match-indices.js";
import type { RegExpBuiltinExecOperands, RegExpBuiltinMatch } from "./regexp-test-body.js";

export interface RegExpResultOperands extends Omit<RegExpBuiltinExecOperands, "search"> {
  /** The ToString'd subject as a carrier value: the result's `input`. */
  readonly input: readonly NeutralInstr[];
  readonly undefinedValue: readonly NeutralInstr[];
  readonly key: (text: string) => readonly NeutralInstr[];
  readonly boxNumber: FuncHandle;
  /** The realm's ArrayCreate `(f64) -> array` and its array define, for the match indices. */
  readonly createArray: FuncHandle;
  /** The result array takes ownership of all elements in the sequence local. */
  readonly newArray: (filled: number, properties: readonly FirstProperty[]) => readonly NeutralInstr[];
  readonly defineArray: FuncHandle;
  readonly arrays: DenseArrayOperations;
  readonly createNull: FuncHandle;
  readonly defineData: FuncHandle;
  readonly units: number;
  /** (#8847) Whether a RegExp of the program can have the `d` flag, so the result may need `indices`. */
  readonly indices: boolean;
}

const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

/** The result of RegExpBuiltinExec as an externref, given the match locals and a local allocator. */
export function regExpExecResult(
  d: RegExpResultOperands,
  { matched, captures }: RegExpBuiltinMatch,
  local: (name: string, type: ValType) => number,
): NeutralInstr[] {
  const [array, group, start] = [local("result", EXTERNREF), local("group", I32), local("start", I32)];
  const namedGroups = local("named-groups", EXTERNREF);
  const elements = local("capture-elements", { kind: "ref", typeIdx: d.arrays.elementsTypeIdx });
  const slot = (offset: number): NeutralInstr[] => [
    get(captures),
    get(group),
    int(2),
    { op: "i32.mul" },
    ...(offset ? [int(offset), { op: "i32.add" } as const] : []),
    { op: "sequence.get", type: d.words },
  ];
  const subjectField = (fieldIdx: number): NeutralInstr[] => [
    get(d.subject),
    { op: "record.get", type: d.flatString, field: fieldIdx },
  ];
  const property = (name: string, value: readonly NeutralInstr[]): FirstProperty => ({ name, key: d.key(name), value });
  const capture: NeutralInstr[] = [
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
        { op: "record.new", type: d.flatString },
        { op: "value.from_object" },
      ],
    },
  ];
  const names = regExpCaptureNames(d, group, local);
  const groups = (): NeutralInstr[] => [get(d.regexp), { op: "record.get", type: d.carrier, field: RE_FIELD_NGROUPS }];
  return [
    get(matched),
    {
      op: "if",
      blockType: { kind: "val", type: EXTERNREF },
      then: [
        ...names.object(capture),
        set(namedGroups),
        // (#9965) The VM already has two slots per group. Fill one dense element per
        // pair, including an own undefined for an unmatched group. Scratch slots stay out.
        ...groups(),
        { op: "sequence.new_default", type: d.arrays.elementsTypeIdx },
        set(elements),
        int(0),
        set(group),
        ...counterLoopInstrs({
          i: group,
          bound: [get(elements), { op: "sequence.length" }],
          body: [
            get(elements),
            get(group),
            ...structuredClone(capture),
            { op: "sequence.set", type: d.arrays.elementsTypeIdx },
          ],
        }),
        ...d.newArray(elements, [
          property("index", [
            get(captures),
            int(0),
            { op: "sequence.get", type: d.words },
            { op: "f64.convert_i32_s" },
            { op: "call", funcIdx: d.boxNumber },
          ]),
          property("input", d.input),
          property("groups", [get(namedGroups)]),
        ]),
        set(array),
        ...(d.indices
          ? [
              ...regExpFlagSet(d.regexp, d.carrier, RE_FLAG_D),
              {
                op: "if" as const,
                blockType: { kind: "empty" as const },
                then: createArrayDataProperty(
                  d.defineArray,
                  [get(array)],
                  d.key("indices"),
                  regExpMatchIndices(d, { group, slot, groupCount: groups, names, local }),
                ),
              },
            ]
          : []),
        get(array),
      ],
      else: [{ op: "value.null" }],
    },
  ];
}
