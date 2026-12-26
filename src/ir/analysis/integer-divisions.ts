// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How the front end writes the divisions of integers: `Math.floor(a / b)`, `Math.trunc(a / b)` and `a % b` (#9224). */
import type { IrInstr, IrInstrBinary, IrInstrUnary, IrUnop, IrValueId } from "../core/nodes.js";

type Definitions = ReadonlyMap<IrValueId, IrInstr>;

export interface RoundedQuotient extends IrInstrBinary {
  readonly rounding: "f64.floor" | "f64.trunc";
}

/** The operands of the quotient that `instr` rounds. */
export function roundedQuotientOf({ op, rand }: IrInstrUnary, defs: Definitions): RoundedQuotient | undefined {
  if (op !== "f64.floor" && op !== "f64.trunc") return undefined;
  const quotient = quotientOf(rand, defs);
  return quotient && { ...quotient, rounding: op };
}

/** The division that defines `value`. */
export function quotientOf(value: IrValueId, defs: Definitions): IrInstrBinary | undefined {
  const def = defs.get(value);
  return def?.kind === "binary" && def.op === "f64.div" ? def : undefined;
}

/** The i64 remainder that `instr` answers as an f64, with the sign of the dividend. */
export function signedRemainderOf({ op, lhs, rhs }: IrInstrBinary, defs: Definitions): IrInstrBinary | undefined {
  if (op !== "f64.copysign") return undefined;
  const wide = convertedBy("f64.convert_i64_s", lhs, defs);
  const remainder = wide === undefined ? undefined : defs.get(wide);
  if (remainder?.kind !== "binary" || remainder.op !== "i64.rem_s") return undefined;
  return convertedBy("i64.trunc_f64_s", remainder.lhs, defs) === rhs ? remainder : undefined;
}

/** The value that `op` converts to `value`. */
export function convertedBy(op: IrUnop, value: IrValueId, defs: Definitions): IrValueId | undefined {
  const def = defs.get(value);
  return def?.kind === "unary" && def.op === op ? def.rand : undefined;
}
