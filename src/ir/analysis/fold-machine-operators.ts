// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the operators of `core/machine-operators.ts` answer for constants, as the Wasm instruction of the name does. */
import type { MachineBinop, MachineUnop } from "../core/machine-operators.js";
import type { IrConst } from "../core/nodes.js";

type Fold<Operand, Answer> = (left: Operand, right: Operand) => Answer | null;

const unsigned = (value: bigint): bigint => BigInt.asUintN(64, value);
const SMALLEST_I64 = -(1n << 63n);

const FLOATS: Readonly<Record<string, Fold<number, number | boolean>>> = {
  "f32.add": (a, b) => a + b,
  "f32.sub": (a, b) => a - b,
  "f32.mul": (a, b) => a * b,
  "f32.div": (a, b) => a / b,
  "f32.eq": (a, b) => a === b,
  "f32.ne": (a, b) => a !== b,
  "f32.lt": (a, b) => a < b,
  "f32.le": (a, b) => a <= b,
  "f32.gt": (a, b) => a > b,
  "f32.ge": (a, b) => a >= b,
};

/** A division that traps is no constant. */
const WORDS: Readonly<Record<string, Fold<number, number>>> = {
  "i32.div_u": (a, b) => (b === 0 ? null : (a >>> 0) / (b >>> 0)),
  "i32.rem_s": (a, b) => (b === 0 ? null : (a | 0) % (b | 0)),
  "i32.rem_u": (a, b) => (b === 0 ? null : (a >>> 0) % (b >>> 0)),
};

const LONGS: Readonly<Record<string, Fold<bigint, bigint | boolean>>> = {
  "i64.sub": (a, b) => a - b,
  "i64.mul": (a, b) => a * b,
  "i64.div_s": (a, b) => (b === 0n || (a === SMALLEST_I64 && b === -1n) ? null : a / b),
  "i64.div_u": (a, b) => (b === 0n ? null : unsigned(a) / unsigned(b)),
  "i64.rem_u": (a, b) => (b === 0n ? null : unsigned(a) % unsigned(b)),
  "i64.and": (a, b) => a & b,
  "i64.or": (a, b) => a | b,
  "i64.xor": (a, b) => a ^ b,
  "i64.shl": (a, b) => a << (b & 63n),
  "i64.shr_s": (a, b) => a >> (b & 63n),
  "i64.shr_u": (a, b) => unsigned(a) >> (b & 63n),
  "i64.ne": (a, b) => a !== b,
  "i64.lt_s": (a, b) => a < b,
  "i64.le_s": (a, b) => a <= b,
  "i64.gt_s": (a, b) => a > b,
  "i64.ge_s": (a, b) => a >= b,
  "i64.le_u": (a, b) => unsigned(a) <= unsigned(b),
  "i64.gt_u": (a, b) => unsigned(a) > unsigned(b),
  "i64.ge_u": (a, b) => unsigned(a) >= unsigned(b),
};

const f32 = (value: number): IrConst => ({ kind: "f32", value: Math.fround(value) });
const f64 = (value: number): IrConst => ({ kind: "f64", value });
const wordOf = (constant: IrConst): number | undefined =>
  constant.kind === "bool" ? Number(constant.value) : constant.kind === "i32" ? constant.value : undefined;

export function foldMachineBinary(op: MachineBinop, left: IrConst, right: IrConst): IrConst | null {
  if (left.kind === "f32" && right.kind === "f32") {
    const answer = FLOATS[op]?.(left.value, right.value) ?? null;
    if (answer === null) return null;
    return typeof answer === "boolean" ? { kind: "bool", value: answer } : f32(answer);
  }
  if (left.kind === "i64" && right.kind === "i64") {
    const answer = LONGS[op]?.(left.value, right.value) ?? null;
    if (answer === null) return null;
    if (typeof answer === "boolean") return { kind: "bool", value: answer };
    return { kind: "i64", value: BigInt.asIntN(64, answer) };
  }
  const [a, b] = [wordOf(left), wordOf(right)];
  if (a === undefined || b === undefined) return null;
  const answer = WORDS[op]?.(a, b) ?? null;
  return answer === null ? null : { kind: "i32", value: answer | 0 };
}

/** The conversions that lose bits of a `NaN` or saturate are left to Wasm. */
export function foldMachineUnary(op: MachineUnop, operand: IrConst): IrConst | null {
  const word = wordOf(operand);
  switch (op) {
    case "f32.neg":
      return operand.kind === "f32" ? f32(-operand.value) : null;
    case "f32.abs":
      return operand.kind === "f32" ? f32(Math.abs(operand.value)) : null;
    case "f32.sqrt":
      return operand.kind === "f32" ? f32(Math.sqrt(operand.value)) : null;
    case "f32.demote_f64":
      return operand.kind === "f64" ? f32(operand.value) : null;
    case "f64.promote_f32":
      return operand.kind === "f32" ? f64(Math.fround(operand.value)) : null;
    case "f32.convert_i32_s":
      return word === undefined ? null : f32(word | 0);
    case "f32.convert_i32_u":
      return word === undefined ? null : f32(word >>> 0);
    case "f64.convert_i32_u":
      return word === undefined ? null : f64(word >>> 0);
    case "f64.convert_i64_u":
      return operand.kind === "i64" ? f64(Number(unsigned(operand.value))) : null;
    default:
      return null;
  }
}
