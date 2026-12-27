// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the operators of `binary` and `unary` take, what they answer, and which of the experimental backends have them:
 * one row each (#9373), those of `machine-operators.ts` in rows made from there. An operator without a row is a compile
 * error.
 */
import {
  MACHINE_BINARY,
  MACHINE_UNARY,
  type MachineBinop,
  type MachineOperator,
  type MachineUnop,
  type NumberKind,
} from "./machine-operators.js";
import type { IrBinop, IrUnop } from "./nodes.js";
import type { IrPartialBackend } from "./operations/operation.js";

type ExperimentalBackend = Exclude<IrPartialBackend, "linear">;
export type WordOperation = "i32.and" | "i32.or" | "i32.xor" | "i32.shl" | "i32.shr_s" | "i32.shr_u" | "i32.mul";

/** A number, or as many of them as a vector holds. */
type OperandKind = NumberKind | "v128";

interface NumberOperator {
  /** The Wasm type of every operand; absent if the operator takes more than one. */
  readonly operand?: OperandKind;
  /** The Wasm type of the result; absent if the instruction chooses between two. */
  readonly result?: OperandKind;
  /** The i32 operation that a JS bitwise operator or `Math.imul` does between ToInt32 of its operands. */
  readonly word?: WordOperation;
  /** WasmGC and linear memory have every operator. */
  readonly experimental: readonly ExperimentalBackend[];
}

const BOTH = ["bytecode", "porffor"] as const;
const PORFFOR = ["porffor"] as const;
const NEITHER = [] as const;

const operator = (
  operand: OperandKind | undefined,
  result: OperandKind,
  experimental: readonly ExperimentalBackend[],
): NumberOperator => ({ operand, result, experimental });

/**
 * Its operands are f64 or i32, and so is its result: a pass may narrow either (#1126). Porffor has it because the shared
 * lowering turns it into conversions and `word` before its emitter sees it (#3499).
 */
const wordOperator = (word: WordOperation): NumberOperator => ({ word, experimental: PORFFOR });

const f64InBoth = operator("f64", "f64", BOTH);
const f64Comparison = operator("f64", "i32", BOTH);
const i32InBoth = operator("i32", "i32", BOTH);
const i32InPorffor = operator("i32", "i32", PORFFOR);
const i64Comparison = operator("i64", "i32", NEITHER);
const referenceTest = operator(undefined, "i32", NEITHER);
const f64InPorffor = operator("f64", "f64", PORFFOR);
const lanes = operator("v128", "v128", NEITHER);

const machineOperators = Object.fromEntries(
  Object.entries<MachineOperator>({ ...MACHINE_BINARY, ...MACHINE_UNARY }).map(([op, { operands, result }]) => [
    op,
    operator(operands, result, NEITHER),
  ]),
) as Record<MachineBinop | MachineUnop, NumberOperator>;

export const NUMBER_OPERATORS: Readonly<Record<IrBinop | IrUnop, NumberOperator>> = {
  ...machineOperators,
  "f64.add": f64InBoth,
  "f64.sub": f64InBoth,
  "f64.mul": f64InBoth,
  "f64.div": f64InBoth,
  "f64.copysign": f64InPorffor,
  "f64.eq": f64Comparison,
  "f64.ne": f64Comparison,
  "f64.lt": f64Comparison,
  "f64.le": f64Comparison,
  "f64.gt": f64Comparison,
  "f64.ge": f64Comparison,

  "i32.eq": i32InBoth,
  "i32.ne": i32InBoth,
  "i32.lt_s": i32InBoth,
  "i32.le_s": i32InBoth,
  "i32.gt_s": i32InBoth,
  "i32.ge_s": i32InBoth,
  "i32.lt_u": i32InPorffor,
  "i32.le_u": i32InPorffor,
  "i32.gt_u": i32InPorffor,
  "i32.ge_u": i32InPorffor,
  "i32.and": i32InPorffor,
  "i32.or": i32InPorffor,
  "i32.add": i32InPorffor,
  "i32.sub": i32InPorffor,
  "i32.mul": i32InPorffor,
  "i32.div_s": operator("i32", "i32", NEITHER),

  "i64.add": operator("i64", "i64", NEITHER),
  "i64.rem_s": operator("i64", "i64", PORFFOR),
  "i64.eq": i64Comparison,
  "i64.lt_u": i64Comparison,

  "js.bitand": wordOperator("i32.and"),
  "js.bitor": wordOperator("i32.or"),
  "js.bitxor": wordOperator("i32.xor"),
  "js.imul": wordOperator("i32.mul"),
  "js.shl": wordOperator("i32.shl"),
  "js.shr_s": wordOperator("i32.shr_s"),
  "js.shr_u": wordOperator("i32.shr_u"),

  "f64.neg": f64InBoth,
  "f64.abs": f64InPorffor,
  "f64.sqrt": f64InPorffor,
  "f64.floor": f64InPorffor,
  "f64.ceil": f64InPorffor,
  "f64.trunc": f64InPorffor,
  "f64.convert_i32_s": operator("i32", "f64", PORFFOR),
  "f64.convert_i64_s": operator("i64", "f64", PORFFOR),
  "f64.reinterpret_i64": operator("i64", "f64", NEITHER),
  "i64.reinterpret_f64": operator("f64", "i64", NEITHER),
  "i32.eqz": i32InPorffor,
  "i32.trunc_sat_f64_s": operator("f64", "i32", PORFFOR),
  "i64.trunc_f64_s": operator("f64", "i64", PORFFOR),
  "i32.wrap_i64": operator("i64", "i32", NEITHER),
  "i64.extend_i32_s": operator("i32", "i64", NEITHER),
  "i64.extend_i32_u": operator("i32", "i64", NEITHER),
  "f64x2.add": lanes,
  "f64x2.sub": lanes,
  "f64x2.mul": lanes,
  "f64x2.div": lanes,
  "f64x2.splat": operator("f64", "v128", NEITHER),
  // Any reference, which is no number type.
  "ref.is_null": referenceTest,
  "ref.eq": referenceTest,
};

/** The operator reads the low 32 bits of its operands only. */
export const isWordOperator = (op: IrBinop): boolean => NUMBER_OPERATORS[op].word !== undefined;
