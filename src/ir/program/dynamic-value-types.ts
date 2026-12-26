// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7561) The dynamic value's carrier, its one coercion, a number, the realm's Boolean (and a constant of it), (#7350
 * B3e) the native string and a statement `if`: a leaf every legalization builder module can import, so none imports another for
 * them (`dynamic-value-chains.ts` re-exports the carrier, its coercion and the Boolean).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";

/** The dynamic value's carrier, the native externref. */
export const CARRIER: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "externref" }) });

/** An unbranded i32: a selector, a flag or a sign. */
export const I32: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "i32" }) });

/** The JS Number, unboxed. */
export const F64: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "f64" }) });

/** The constant Number `value` into `result`. */
export const numberConst = (value: number, result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result,
  resultType: F64,
});

/** The `null` carrier into `result`. */
export const nullConst = (result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "null", ty: CARRIER },
  result,
  resultType: CARRIER,
});

/** The native string. */
export const STRING: IrType = Object.freeze({ kind: "string" });

/** The Boolean the realm's tests and `delete` answer (the chains' `TEST_RESULT` is unbranded). */
export const BOOLEAN: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "i32", boolean: true }) });

/** The constant Boolean `value` into `result`. */
export const booleanConst = (value: boolean, result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "bool", value },
  result,
  resultType: BOOLEAN,
});

/** `if (cond) then else otherwise` as a statement. */
export const statementIf = (cond: IrValueId, then: IrInstr[], otherwise: IrInstr[] = []): IrInstr => ({
  kind: "if.stmt",
  cond,
  then,
  else: otherwise,
  result: null,
  resultType: null,
});

/**
 * (#7732) A Boolean of two f64s (`f64.eq`, `f64.ne`, `f64.ge`, `f64.le`, `f64.lt`), two Booleans (`i32.and`, `i32.or`)
 * or (#8109) two i32 codes (`i32.eq`) into `result`.
 */
export const booleanOf = (
  op: "f64.eq" | "f64.ne" | "f64.ge" | "f64.le" | "f64.lt" | "i32.and" | "i32.or" | "i32.eq",
  lhs: IrValueId,
  rhs: IrValueId,
  result: IrValueId,
): IrInstr => ({ kind: "binary", op, lhs, rhs, result, resultType: BOOLEAN });

/** (#8328) The Number of an f64 operation on two Numbers into `result`. */
export const numberOf = (
  op: "f64.add" | "f64.sub" | "f64.mul" | "f64.div",
  lhs: IrValueId,
  rhs: IrValueId,
  result: IrValueId,
): IrInstr => ({ kind: "binary", op, lhs, rhs, result, resultType: F64 });

/** The f64 `lhs + rhs` into `result`. */
export const sum = (lhs: IrValueId, rhs: IrValueId, result: IrValueId): IrInstr =>
  numberOf("f64.add", lhs, rhs, result);

/** The f64 `lhs - rhs` into `result`. */
export const difference = (lhs: IrValueId, rhs: IrValueId, result: IrValueId): IrInstr =>
  numberOf("f64.sub", lhs, rhs, result);

/** The carrier value `value` (a native string or a carrier value) into `result`, unchanged. */
export const carried = (value: IrValueId, result: IrValueId): IrInstr => ({
  kind: "coerce.to_externref",
  value,
  result,
  resultType: CARRIER,
});

/** `!==`/`!=`: the positive test into a fresh value, then its negation into the comparison's result. */
export const withSense = (
  fresh: () => IrValueId,
  instr: IrInstr,
  negate: boolean,
  positive: (result: IrValueId) => IrInstr[],
): IrInstr[] => {
  if (!negate) return positive(instr.result!);
  const value = fresh();
  return [
    ...positive(value),
    { kind: "unary", op: "i32.eqz", rand: value, result: instr.result, resultType: instr.resultType },
  ];
};
