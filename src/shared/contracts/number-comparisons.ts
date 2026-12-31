// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The operators that compare two numbers: what each asks, and as what it reads its operands (#8891). Two int32 or two
 * uint32 compare as i32 the way they do as f64. Shared by the IR, which narrows a comparison, and the WasmGC backend,
 * which does the same behind the conversion of a number read from an object.
 */
const OPERATORS = {
  eq: { f64: "f64.eq", int64: "i64.eq", int32: "i32.eq", uint32: "i32.eq" },
  ne: { f64: "f64.ne", int64: "i64.ne", int32: "i32.ne", uint32: "i32.ne" },
  lt: { f64: "f64.lt", int64: "i64.lt_s", int32: "i32.lt_s", uint32: "i32.lt_u" },
  le: { f64: "f64.le", int64: "i64.le_s", int32: "i32.le_s", uint32: "i32.le_u" },
  gt: { f64: "f64.gt", int64: "i64.gt_s", int32: "i32.gt_s", uint32: "i32.gt_u" },
  ge: { f64: "f64.ge", int64: "i64.ge_s", int32: "i32.ge_s", uint32: "i32.ge_u" },
} as const;

export type NumberRelation = keyof typeof OPERATORS;
/** The relations of an order, which say which one of two numbers is the greater one. */
export type OrderRelation = Exclude<NumberRelation, "eq" | "ne">;
type NumberReading = keyof (typeof OPERATORS)[NumberRelation];
type NumberComparisonOperator = (typeof OPERATORS)[NumberRelation][NumberReading];

export interface NumberComparison {
  readonly relation: NumberRelation;
  readonly operands: NumberReading;
}

/** Each reading replaces the ones before it, so the equality of two words is taken as one of int32. */
const READINGS: readonly NumberReading[] = ["f64", "int64", "uint32", "int32"];
const COMPARISONS: ReadonlyMap<string, NumberComparison> = new Map(
  READINGS.flatMap((operands) =>
    (Object.keys(OPERATORS) as NumberRelation[]).map(
      (relation) => [OPERATORS[relation][operands], { relation, operands }] as const,
    ),
  ),
);

export const numberComparisonOf = (op: string): NumberComparison | undefined => COMPARISONS.get(op);

export const numberComparisonOperator = (relation: NumberRelation, operands: NumberReading): NumberComparisonOperator =>
  OPERATORS[relation][operands];
