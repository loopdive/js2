// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What an instruction does with each value it uses, for the ownership (#1587) and the escape analysis (#747). The
 * buffers of a control-flow instruction are the caller's to walk.
 */
import { rowOf, runsCode, valuesOf } from "../core/instruction-fields.js";
import type { IrBinop, IrInstr, IrValueId } from "../core/nodes.js";
import type { OperandFate } from "../core/operations/operation.js";

export interface OperandUse {
  readonly value: IrValueId;
  readonly fate: OperandFate;
}

const NUMERIC_CARRIERS: ReadonlySet<string> = new Set(["i32", "i64", "f32", "f64"]);

/** What becomes of an operand that the result is made of: a number or a bit cannot carry a reference. */
function converted({ resultType }: IrInstr): OperandFate {
  const isNumber = resultType === null || (resultType.kind === "val" && NUMERIC_CARRIERS.has(resultType.val.kind));
  return isNumber ? "read" : "carried";
}

const NO_USES: readonly OperandUse[] = [];
const COMPARES_REFERENCES: ReadonlySet<IrBinop> = new Set(["i32.eq", "i32.ne"]);

/** What `instr` does with the values it uses at its own level. */
export function operandUses(instr: IrInstr): readonly OperandUse[] {
  const isIdentity =
    instr.kind === "binary"
      ? COMPARES_REFERENCES.has(instr.op)
      : instr.kind === "intrinsic" && instr.id === "js.value.strict_eq";
  // Every other operator takes numbers and bits.
  if (instr.kind === "binary" && !isIdentity) return NO_USES;
  const uses: OperandUse[] = [];
  const row = rowOf(instr.kind);
  const isAnyCode = runsCode(instr, row);
  for (const { name, fate: usual } of row.operands) {
    const own = isIdentity ? "identity" : usual === "converted" ? converted(instr) : usual;
    for (const value of valuesOf(instr, name)) uses.push({ value, fate: isAnyCode ? "opaque" : own });
  }
  return uses;
}
