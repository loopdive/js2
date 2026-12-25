// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The operators of languages whose numbers have a width: `f32`, `i64` and the divisions of integers. Each one is the
 * Wasm instruction of its name, on operands and with a result of one kind. The operators that JavaScript's numbers
 * need are in `nodes.ts`; `js.bitand` and its siblings on two `i32` are the bit operators of that width.
 */

export type NumberKind = "i32" | "i64" | "f32" | "f64";

export interface MachineOperator {
  readonly operands: NumberKind;
  readonly result: NumberKind;
  /** It traps for some operands, such as a zero that it would divide by. */
  readonly mayTrap?: true;
}

const calculates = <K extends NumberKind>(kind: K) => ({ operands: kind, result: kind }) as const;
const compares = <K extends NumberKind>(kind: K) => ({ operands: kind, result: "i32" }) as const;
const divides = <K extends NumberKind>(kind: K) => ({ operands: kind, result: kind, mayTrap: true }) as const;
const converts = <F extends NumberKind, T extends NumberKind>(from: F, to: T) =>
  ({ operands: from, result: to }) as const;

export const MACHINE_BINARY = {
  "f32.add": calculates("f32"),
  "f32.sub": calculates("f32"),
  "f32.mul": calculates("f32"),
  "f32.div": calculates("f32"),
  "f32.copysign": calculates("f32"),
  "f32.eq": compares("f32"),
  "f32.ne": compares("f32"),
  "f32.lt": compares("f32"),
  "f32.le": compares("f32"),
  "f32.gt": compares("f32"),
  "f32.ge": compares("f32"),
  "i32.div_u": divides("i32"),
  "i32.rem_s": divides("i32"),
  "i32.rem_u": divides("i32"),
  "i32.rotl": calculates("i32"),
  "i64.sub": calculates("i64"),
  "i64.mul": calculates("i64"),
  "i64.div_s": divides("i64"),
  "i64.div_u": divides("i64"),
  "i64.rem_u": divides("i64"),
  "i64.and": calculates("i64"),
  "i64.or": calculates("i64"),
  "i64.xor": calculates("i64"),
  "i64.shl": calculates("i64"),
  "i64.shr_s": calculates("i64"),
  "i64.shr_u": calculates("i64"),
  "i64.rotl": calculates("i64"),
  "i64.ne": compares("i64"),
  "i64.lt_s": compares("i64"),
  "i64.le_s": compares("i64"),
  "i64.gt_s": compares("i64"),
  "i64.ge_s": compares("i64"),
  "i64.le_u": compares("i64"),
  "i64.gt_u": compares("i64"),
  "i64.ge_u": compares("i64"),
} as const satisfies Readonly<Record<string, MachineOperator>>;

export const MACHINE_UNARY = {
  "f32.neg": calculates("f32"),
  "f32.abs": calculates("f32"),
  "f32.sqrt": calculates("f32"),
  "f32.floor": calculates("f32"),
  "f32.ceil": calculates("f32"),
  "f32.trunc": calculates("f32"),
  "f32.nearest": calculates("f32"),
  "f64.nearest": calculates("f64"),
  "i32.clz": calculates("i32"),
  "i32.ctz": calculates("i32"),
  "i32.popcnt": calculates("i32"),
  "i64.clz": calculates("i64"),
  "i64.ctz": calculates("i64"),
  "i64.popcnt": calculates("i64"),
  "f32.reinterpret_i32": converts("i32", "f32"),
  "i32.reinterpret_f32": converts("f32", "i32"),
  "f32.demote_f64": converts("f64", "f32"),
  "f64.promote_f32": converts("f32", "f64"),
  "f32.convert_i32_s": converts("i32", "f32"),
  "f32.convert_i32_u": converts("i32", "f32"),
  "f32.convert_i64_s": converts("i64", "f32"),
  "f32.convert_i64_u": converts("i64", "f32"),
  "f64.convert_i32_u": converts("i32", "f64"),
  "f64.convert_i64_u": converts("i64", "f64"),
  "i32.trunc_sat_f64_u": converts("f64", "i32"),
  "i64.trunc_sat_f64_s": converts("f64", "i64"),
  "i64.trunc_sat_f64_u": converts("f64", "i64"),
} as const satisfies Readonly<Record<string, MachineOperator>>;

export type MachineBinop = keyof typeof MACHINE_BINARY;
export type MachineUnop = keyof typeof MACHINE_UNARY;

const OPERATORS: Readonly<Record<string, MachineOperator>> = { ...MACHINE_BINARY, ...MACHINE_UNARY };

export const machineOperator = (op: string): MachineOperator | undefined =>
  Object.hasOwn(OPERATORS, op) ? OPERATORS[op] : undefined;
