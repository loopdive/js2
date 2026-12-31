// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a property can have a getter or a setter that runs in the program (#7354 O2, #8686). */
import { PROGRAM_ACCESSOR_HALVES, PROTO_KEY } from "../../runtime/contracts/program-accessors.js";
import { calledIntrinsic, forEachBodyInstruction } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrValueId } from "../core/nodes.js";
import { NATIVE_INTRINSIC_SELECTORS } from "../../runtime/contracts/native-realm-catalog.js";
import { definesAccessors } from "../runtime/ordinary-object-callables.js";

/** Whether `instr` gives a property such an accessor, or names one of the realm's. */
export function bringsProgramAccessor(
  instr: IrInstr,
  definitionOf: (value: IrValueId) => IrInstr | undefined,
): boolean {
  const symbol = calledIntrinsic(instr);
  if (symbol === undefined || instr.kind !== "call") return false;
  if (symbol !== "js.object.intrinsic") return definesAccessors(symbol);
  const selector = definitionOf(instr.args.at(-1)!);
  return (
    selector?.kind === "const" &&
    selector.value.kind === "i32" &&
    Object.hasOwn(PROGRAM_ACCESSOR_HALVES, NATIVE_INTRINSIC_SELECTORS[selector.value.value]!)
  );
}

/** `functions` are all of the program. `__proto__` counts wherever the program spells it, not only as a key. */
export function hasProgramAccessors(functions: readonly IrFunction[]): boolean {
  return functions.some((fn) => {
    const definitions = new Map<IrValueId, IrInstr>();
    forEachBodyInstruction(fn, (instr) => instr.result !== null && definitions.set(instr.result, instr));
    let found = false;
    forEachBodyInstruction(fn, (instr) => {
      found ||= instr.kind === "string.const" && instr.value === PROTO_KEY;
      found ||= bringsProgramAccessor(instr, (value) => definitions.get(value));
    });
    return found;
  });
}
