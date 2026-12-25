// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the operators of `binary` and `unary` take, what they answer, and which of the experimental backends have them:
 * one row each (#9373). An operator without a row is a compile error.
 */
import type { IrBinop, IrUnop } from "./nodes.js";

type Scalar = "i32" | "i64" | "f64";
type ExperimentalBackend = "bytecode" | "porffor";
export type WordOperation = "i32.and" | "i32.or" | "i32.xor" | "i32.shl" | "i32.shr_s" | "i32.shr_u";

export interface NumberOperator {
  /** The Wasm type of every operand; absent if the operator takes more than one. */
  readonly operand?: Scalar;
  /** The Wasm type of the result; absent if the instruction chooses between two. */
  readonly result?: Scalar;
  /** The i32 operation that a JS bitwise operator does between ToInt32 of its operands. */
  readonly word?: WordOperation;
  /** WasmGC and linear memory have every operator. */
  readonly experimental: readonly ExperimentalBackend[];
}

const BOTH = ["bytecode", "porffor"] as const;
const PORFFOR = ["porffor"] as const;
const NEITHER = [] as const;

const operator = (
  operand: Scalar | undefined,
  result: Scalar,
  experimental: readonly ExperimentalBackend[],
): NumberOperator => ({ operand, result, experimental });

/** Its operands are f64 or i32, and so is its result: a pass may narrow either (#1126). */
const wordOperator = (word: WordOperation): NumberOperator => ({ word, experimental: PORFFOR });

const f64Arithmetic = operator("f64", "f64", BOTH);
const f64Comparison = operator("f64", "i32", BOTH);
const i32Signed = operator("i32", "i32", BOTH);
const i32Operation = operator("i32", "i32", PORFFOR);
const i64Arithmetic = operator("i64", "i64", NEITHER);
const i64Comparison = operator("i64", "i32", NEITHER);
const f64Operation = operator("f64", "f64", PORFFOR);

const OPERATORS: Readonly<Record<IrBinop | IrUnop, NumberOperator>> = {
  "f64.add": f64Arithmetic,
  "f64.sub": f64Arithmetic,
  "f64.mul": f64Arithmetic,
  "f64.div": f64Arithmetic,
  "f64.copysign": f64Operation,
  "f64.eq": f64Comparison,
  "f64.ne": f64Comparison,
  "f64.lt": f64Comparison,
  "f64.le": f64Comparison,
  "f64.gt": f64Comparison,
  "f64.ge": f64Comparison,

  "i32.eq": i32Signed,
  "i32.ne": i32Signed,
  "i32.lt_s": i32Signed,
  "i32.le_s": i32Signed,
  "i32.gt_s": i32Signed,
  "i32.ge_s": i32Signed,
  "i32.lt_u": i32Operation,
  "i32.le_u": i32Operation,
  "i32.gt_u": i32Operation,
  "i32.ge_u": i32Operation,
  "i32.and": i32Operation,
  "i32.or": i32Operation,
  "i32.add": i32Operation,
  "i32.sub": i32Operation,
  "i32.mul": i32Operation,
  "i32.div_s": operator("i32", "i32", NEITHER),

  "i64.add": i64Arithmetic,
  "i64.sub": i64Arithmetic,
  "i64.mul": i64Arithmetic,
  "i64.rem_s": operator("i64", "i64", PORFFOR),
  "i64.eq": i64Comparison,
  "i64.ne": i64Comparison,
  "i64.lt_s": i64Comparison,
  "i64.le_s": i64Comparison,
  "i64.gt_s": i64Comparison,
  "i64.ge_s": i64Comparison,
  "i64.lt_u": i64Comparison,

  "js.bitand": wordOperator("i32.and"),
  "js.bitor": wordOperator("i32.or"),
  "js.bitxor": wordOperator("i32.xor"),
  "js.shl": wordOperator("i32.shl"),
  "js.shr_s": wordOperator("i32.shr_s"),
  "js.shr_u": wordOperator("i32.shr_u"),

  "f64.neg": f64Arithmetic,
  "f64.abs": f64Operation,
  "f64.sqrt": f64Operation,
  "f64.floor": f64Operation,
  "f64.ceil": f64Operation,
  "f64.trunc": f64Operation,
  "f64.convert_i32_s": operator("i32", "f64", PORFFOR),
  "f64.convert_i64_s": operator("i64", "f64", PORFFOR),
  "f64.reinterpret_i64": operator("i64", "f64", NEITHER),
  "i64.reinterpret_f64": operator("f64", "i64", NEITHER),
  "i32.eqz": i32Operation,
  "i32.trunc_sat_f64_s": operator("f64", "i32", PORFFOR),
  "i64.trunc_f64_s": operator("f64", "i64", PORFFOR),
  "i32.wrap_i64": operator("i64", "i32", NEITHER),
  "i64.extend_i32_s": operator("i32", "i64", NEITHER),
  "i64.extend_i32_u": operator("i32", "i64", NEITHER),
  // Any reference, which is no number type.
  "ref.is_null": operator(undefined, "i32", NEITHER),
};

export const numberOperator = (op: IrBinop | IrUnop): NumberOperator => OPERATORS[op];

/** The operator reads the low 32 bits of its operands only. */
export const isWordOperator = (op: IrBinop | IrUnop): boolean => OPERATORS[op].word !== undefined;
