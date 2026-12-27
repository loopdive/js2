// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What an instruction does with each value it uses: the one table the ownership (#1587) and the escape analysis (#747)
 * ask. An instruction kind without a row lets go of its operands (`opaque`), so a new kind cannot make either analysis
 * claim too much. The buffers of a control-flow instruction are the caller's to walk.
 */
import { fieldOf, isDescribed, rowOf, runsCode, type DescribedInstr } from "../core/instruction-fields.js";
import { directUses, type IrInstr, type IrValueId } from "../core/nodes.js";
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

function describedUses(instr: DescribedInstr): readonly OperandUse[] {
  const uses: OperandUse[] = [];
  const row = rowOf(instr.kind);
  const isAnyCode = runsCode(instr, row);
  for (const { name, fate: usual } of row.operands) {
    const fate = isAnyCode ? "opaque" : usual === "converted" ? converted(instr) : usual;
    const field = fieldOf<IrValueId | readonly IrValueId[]>(instr, name);
    if (typeof field === "number") uses.push({ value: field, fate });
    else for (const value of field) uses.push({ value, fate });
  }
  return uses;
}

/** What `instr` does with the values it uses at its own level. */
export function operandUses(instr: IrInstr): readonly OperandUse[] {
  if (isDescribed(instr)) return describedUses(instr);
  const all = (fate: OperandFate): OperandUse[] => directUses(instr).map((value) => ({ value, fate }));
  switch (instr.kind) {
    case "object.get":
    case "fnctor.get":
    case "class.get":
    case "class.instanceof":
    case "refcell.get":
    case "closure.cap":
    case "if.stmt":
    case "switch":
    case "while.loop":
    case "for.loop":
      return all("read");
    case "binary":
      // Every other operator takes numbers and bits.
      return instr.op === "i32.eq" || instr.op === "i32.ne" ? all("identity") : [];
    case "intrinsic":
      if (instr.id === "js.value.strict_eq") return all("identity");
      return all(converted(instr));
    case "unary":
      return all(converted(instr));
    case "select":
      return [
        { value: instr.condition, fate: "read" },
        { value: instr.whenTrue, fate: "carried" },
        { value: instr.whenFalse, fate: "carried" },
      ];
    case "if":
      return [
        { value: instr.cond, fate: "read" },
        { value: instr.thenValue, fate: "carried" },
        { value: instr.elseValue, fate: "carried" },
      ];
    case "slot.write": // the slot carries it to its reads
      return all("carried");
    case "object.set":
    case "class.set":
      return [
        { value: instr.value, fate: "write" },
        { value: instr.newValue, fate: "stored" },
      ];
    case "refcell.set":
      return [
        { value: instr.cell, fate: "write" },
        { value: instr.value, fate: "stored" },
      ];
    case "object.new":
    case "refcell.new":
      return all("stored");
    case "closure.new":
      return all("captured");
    case "early.return":
    case "async.return":
      return all("returned");
    default:
      return all("opaque");
  }
}
