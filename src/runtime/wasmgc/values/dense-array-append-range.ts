// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10025) `js.object.try-append-range(target, at, source, from, to) -> done`: the elements of `source` from the index
 * `from` before `to`, defined on `target` from the index `at` on, in one copy. Both are dense arrays, `source` has an
 * element at every index of the range, and `at` is the place behind the last element of `target`: reading and defining
 * them runs no code. It answers 0 before any change for everything else, and for an empty range.
 */
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  type Definition,
  denseArrayField,
  type DenseArrayTypes,
  denseLength,
  LARGEST_DENSE_LENGTH,
  moveToLarger,
  requireDense,
  writeDenseArrayField,
  writeDenseLength,
} from "./dense-array-bodies.js";
import {
  i32Const as n,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
} from "./emit-idioms.js";

const EXTERNREF: ValType = { kind: "externref" };
const F64: ValType = { kind: "f64" };
export const APPEND_RANGE_PARAMETERS: readonly ValType[] = [EXTERNREF, F64, EXTERNREF, F64, F64];
const [TARGET, AT, SOURCE, FROM, TO] = [0, 1, 2, 3, 4];

/** The spare places of a sequence that grows, so that a few more elements behind the range need no second one. */
const SPARE = 4;

export function buildAppendRange(d: DenseArrayTypes): Definition {
  const array = (name: string) => ({ name, type: nullableRef(d.arrayTypeIdx) });
  const elements = (name: string) => ({ name, type: nullableRef(d.elementsTypeIdx) });
  const { locals, at } = localSlotTable(5, {
    source: array("source"),
    sourceElements: elements("source elements"),
    target: array("target"),
    targetElements: elements("target elements"),
    larger: elements("larger"),
    size: i32Local("size"),
    first: i32Local("first"),
    count: i32Local("count"),
    end: i32Local("end"),
    length: i32Local("length"),
  });
  const { source, sourceElements, target, targetElements, larger, size, first, count, end, length } = at;
  const leave: NeutralInstr = { op: "br_if", depth: 0 };
  const dense = (value: number, slots: { array: number; elements: number }): NeutralInstr[] =>
    requireDense(d, [get(value), { op: "value.to_object" }], slots);
  const sizeOf = (slot: number): NeutralInstr[] => [get(slot), denseArrayField(d, "size")];
  const attempt: NeutralInstr[] = [
    get(FROM),
    get(TO),
    { op: "f64.lt" },
    { op: "i32.eqz" },
    leave,
    ...dense(SOURCE, { array: source, elements: sourceElements }),
    get(TO),
    ...sizeOf(source),
    { op: "f64.convert_i32_s" },
    { op: "f64.gt" },
    leave,
    ...dense(TARGET, { array: target, elements: targetElements }),
    ...sizeOf(target),
    tee(size),
    { op: "f64.convert_i32_s" },
    get(AT),
    { op: "f64.ne" },
    leave,
    get(TO),
    { op: "i32.trunc_sat_f64_s" },
    get(FROM),
    { op: "i32.trunc_sat_f64_s" },
    tee(first),
    { op: "i32.sub" },
    tee(count),
    get(size),
    { op: "i32.add" },
    tee(end),
    n(LARGEST_DENSE_LENGTH),
    { op: "i32.gt_s" },
    leave,
    get(target),
    ...denseLength(d),
    set(length),
    get(targetElements),
    { op: "sequence.length" },
    get(end),
    { op: "i32.lt_s" },
    ifEmpty([
      // An array made for just this range has its length already. Any other gets at least twice its size: many ranges in
      // turn cost no more than their elements, and a length far above them no memory.
      get(end),
      get(end),
      get(size),
      { op: "i32.add" },
      n(SPARE),
      { op: "i32.add" },
      get(end),
      get(length),
      { op: "i32.eq" },
      { op: "select" },
      ...moveToLarger(d, { elements: targetElements, larger, size }),
      get(target),
      get(targetElements),
      writeDenseArrayField(d, "elements"),
    ]),
    get(targetElements),
    get(size),
    get(sourceElements),
    get(first),
    get(count),
    { op: "sequence.copy", to: d.elementsTypeIdx, from: d.elementsTypeIdx },
    get(target),
    get(end),
    writeDenseArrayField(d, "size"),
    get(length),
    get(end),
    { op: "i32.lt_s" },
    ifEmpty(writeDenseLength(d, target, [get(end)])),
    n(1),
    { op: "return" },
  ];
  return { locals, body: [{ op: "block", blockType: { kind: "empty" }, body: attempt }, n(0)] };
}
