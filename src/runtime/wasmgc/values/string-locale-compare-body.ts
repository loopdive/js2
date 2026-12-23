// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  COLLATION_TABLE_SIZE,
  END_WEIGHT,
  IDEOGRAPHS,
  NO_WEIGHT,
  OUTSIDE_COLLATION,
} from "../../../shared/contracts/root-collation.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { counterLoopInstrs, i32Const, localGet, localSet } from "./emit-idioms.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  flatStringField,
  type NativeStringLayout,
} from "./string-layouts.js";

const I32: ValType = { kind: "i32" };

const when = (then: NeutralInstr[], otherwise?: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: { kind: "empty" },
  then,
  ...(otherwise === undefined ? {} : { else: otherwise }),
});

/**
 * (#8689) `(left, right, weights) -> i32`: the order (-1, 0, 1) of two strings in the root collation, or
 * `OUTSIDE_COLLATION`. `weights` is `COLLATION_WEIGHTS`. The first difference between letters decides, and between
 * strings of the same letters the first difference in case.
 */
export function buildStringLocaleCompareDefinition(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx" | "anyStrTypeIdx">,
  flattenHandle: number,
): NeutralFunction {
  const { nativeStrTypeIdx: flat, nativeStrDataTypeIdx: dataType } = layout;
  const data: ValType = { kind: "ref", typeIdx: dataType };
  const params = flatStringParams(
    flat,
    flattenHandle,
    ["left", "right", "weights"],
    {
      params: ["left", "right", "weights"],
      locals: [
        { name: "leftData", type: data },
        { name: "leftOff", type: I32 },
        { name: "leftLength", type: I32 },
        { name: "leftUnit", type: I32 },
        { name: "leftWeight", type: I32 },
        { name: "rightData", type: data },
        { name: "rightOff", type: I32 },
        { name: "rightLength", type: I32 },
        { name: "rightUnit", type: I32 },
        { name: "rightWeight", type: I32 },
        { name: "weightsData", type: data },
        { name: "weightsOff", type: I32 },
        { name: "i", type: I32 },
        { name: "length", type: I32 },
        { name: "byLetter", type: I32 },
        { name: "byCase", type: I32 },
      ],
    },
    layout.anyStrTypeIdx,
  );
  const [leftSource, rightSource, weightsSource] = params.sources as [number, number, number];
  const s = params.slots;
  const left = { data: s.leftData, off: s.leftOff, length: s.leftLength, unit: s.leftUnit, weight: s.leftWeight };
  const right = { data: s.rightData, off: s.rightOff, length: s.rightLength, unit: s.rightUnit, weight: s.rightWeight };

  const read = (source: number, field: number, into: number): NeutralInstr[] => [
    ...flatStringField(source, flat, field),
    localSet(into),
  ];
  const unitAt = (array: number, offset: number, index: number): NeutralInstr[] => [
    localGet(array),
    localGet(offset),
    localGet(index),
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: dataType },
  ];
  /** The weight of `side`'s code unit `i`. */
  const weigh = (side: typeof left): NeutralInstr[] => [
    i32Const(END_WEIGHT),
    localSet(side.weight),
    localGet(s.i),
    localGet(side.length),
    { op: "i32.lt_s" },
    when([
      ...unitAt(side.data, side.off, s.i),
      localSet(side.unit),
      localGet(side.unit),
      i32Const(COLLATION_TABLE_SIZE),
      { op: "i32.lt_u" },
      when(
        [...unitAt(s.weightsData, s.weightsOff, side.unit), localSet(side.weight)],
        [
          i32Const(IDEOGRAPHS.weight),
          i32Const(NO_WEIGHT),
          localGet(side.unit),
          i32Const(IDEOGRAPHS.first),
          { op: "i32.sub" },
          i32Const(IDEOGRAPHS.count),
          { op: "i32.lt_u" },
          { op: "select" },
          localSet(side.weight),
        ],
      ),
    ]),
  ];
  /** `order`, still 0, set to the sign of the difference between the two weights without their low `shift` bits. */
  const decide = (order: number, shift: number): NeutralInstr[] => {
    const compared = (op: "i32.gt_u" | "i32.lt_u"): NeutralInstr[] => [
      ...[left, right].flatMap(({ weight }): NeutralInstr[] => [
        localGet(weight),
        i32Const(shift),
        { op: "i32.shr_u" },
      ]),
      { op },
    ];
    return [
      localGet(order),
      { op: "i32.eqz" },
      when([...compared("i32.gt_u"), ...compared("i32.lt_u"), { op: "i32.sub" }, localSet(order)]),
    ];
  };
  const outside: NeutralInstr[] = [i32Const(OUTSIDE_COLLATION), { op: "return" }];
  const body: NeutralInstr[] = [
    ...read(leftSource, NATIVE_STR_FIELD_DATA, left.data),
    ...read(leftSource, NATIVE_STR_FIELD_OFF, left.off),
    ...read(leftSource, NATIVE_STR_FIELD_LEN, left.length),
    ...read(rightSource, NATIVE_STR_FIELD_DATA, right.data),
    ...read(rightSource, NATIVE_STR_FIELD_OFF, right.off),
    ...read(rightSource, NATIVE_STR_FIELD_LEN, right.length),
    ...read(weightsSource, NATIVE_STR_FIELD_DATA, s.weightsData),
    ...read(weightsSource, NATIVE_STR_FIELD_OFF, s.weightsOff),
    localGet(left.length),
    localGet(right.length),
    localGet(left.length),
    localGet(right.length),
    { op: "i32.gt_s" },
    { op: "select" },
    localSet(s.length),
    // Every unit is weighed, also past the deciding one: an unknown one may be a mark on the character before it.
    ...counterLoopInstrs<NeutralInstr>({
      i: s.i,
      bound: [localGet(s.length)],
      body: [
        ...weigh(left),
        ...weigh(right),
        localGet(left.weight),
        { op: "i32.eqz" },
        localGet(right.weight),
        { op: "i32.eqz" },
        { op: "i32.or" },
        when(outside),
        // Two ideographs have one weight here, so where they differ while nothing has decided the order is unknown.
        localGet(s.byLetter),
        { op: "i32.eqz" },
        localGet(left.weight),
        i32Const(IDEOGRAPHS.weight),
        { op: "i32.eq" },
        { op: "i32.and" },
        localGet(right.weight),
        i32Const(IDEOGRAPHS.weight),
        { op: "i32.eq" },
        { op: "i32.and" },
        localGet(left.unit),
        localGet(right.unit),
        { op: "i32.ne" },
        { op: "i32.and" },
        when(outside),
        ...decide(s.byLetter, 1),
        ...decide(s.byCase, 0),
      ],
    }),
    localGet(s.byLetter),
    localGet(s.byCase),
    localGet(s.byLetter),
    { op: "select" },
  ];
  return { locals: params.locals, body: [...params.preamble, ...castFlatReads(body, flat)] };
}
