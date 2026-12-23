// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What an instruction does with each value it uses: the one table the ownership (#1587) and the escape analysis (#747)
 * ask. An instruction kind without a row lets go of its operands (`opaque`), so a new kind cannot make either analysis
 * claim too much. The buffers of a control-flow instruction are the caller's to walk.
 */
import { directUses, type IrInstr, type IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";

/**
 * - `read` / `write`: the instruction looks at the object or changes a field of it, and keeps no reference;
 * - `identity`: it compares the reference;
 * - `carried`: its result may be the operand or hold it;
 * - `stored`, `captured`, `returned`: a field, a closure or the caller has the reference afterwards;
 * - `opaque`: anything may have it.
 */
export type OperandFate = "read" | "write" | "identity" | "carried" | "stored" | "captured" | "returned" | "opaque";

export interface OperandUse {
  readonly value: IrValueId;
  readonly fate: OperandFate;
}

const NUMERIC_CARRIERS: ReadonlySet<string> = new Set(["i32", "i64", "f32", "f64"]);

/** A result that is a number or a bit cannot carry a reference. */
function carriesReference(type: IrType | null): boolean {
  return type !== null && !(type.kind === "val" && NUMERIC_CARRIERS.has(type.val.kind));
}

/** What `instr` does with the values it uses at its own level. */
export function operandUses(instr: IrInstr): readonly OperandUse[] {
  const all = (fate: OperandFate): OperandUse[] => directUses(instr).map((value) => ({ value, fate }));
  switch (instr.kind) {
    case "object.get":
    case "fnctor.get":
    case "class.get":
    case "class.instanceof":
    case "refcell.get":
    case "closure.cap":
    case "vec.len":
    case "vec.get":
    case "forof.vec":
    case "string.len":
    case "string.eq":
    case "string.char_code_at":
    case "string.repeat": // a distinct text
    case "tag.test":
    case "dyn.truthy":
    case "dyn.typeof":
    case "if.stmt":
    case "switch":
    case "while.loop":
    case "for.loop":
      return all("read");
    case "binary":
      // Every other operator takes numbers and bits.
      return instr.op === "i32.eq" || instr.op === "i32.ne" ? all("identity") : [];
    case "dyn.eq": // a loose comparison converts, which runs the program's code
      return all(instr.loose ? "opaque" : "identity");
    case "unary":
    case "intrinsic":
    case "box":
    case "unbox":
    case "coerce.to_externref":
    case "coerce.from_externref":
    case "string.concat":
    case "string.char_at":
    case "dyn.string_carrier":
      return all(carriesReference(instr.resultType) ? "carried" : "read");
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
    case "vec.set_length":
      return [
        { value: instr.vec, fate: "write" },
        { value: instr.length, fate: "read" },
      ];
    case "object.new":
    case "refcell.new":
    case "vec.new_fixed":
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
