// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9680) Whether a loop on typed arrays may take an element that an array lacks for a NaN:
 *
 *     a[i] = a[i + 1] * 2;            // undefined * 2 is NaN * 2
 *     last = a[i]; … return last;     // not here: undefined is no NaN
 *
 * The copy of a loop that writes cannot be left, so its reads answer an f64 whatever the index is.
 */
import { directUses, type IrInstr, type IrValueId } from "../core/nodes.js";
import type { Incoming } from "./number-loops.js";
import { convertedToNumber, dynamicOperationOf, isOnNumbers } from "./dynamic-operations.js";
import type { SteadyArrays } from "./steady-array-reads.js";

/**
 * Whether everything in `instrs` that takes an element makes of undefined what it makes of a NaN. `slots` are the
 * variables that the loop keeps as Numbers, and `numbers` its values that are Numbers if every element is one.
 */
export function lacksUnseen(
  instrs: readonly IrInstr[],
  arrays: SteadyArrays,
  slots: ReadonlyMap<number, Incoming>,
  numbers: ReadonlySet<IrValueId>,
): boolean {
  const { values, variables } = lackingIn(instrs, arrays);
  // The code behind the loop would read a NaN.
  if ([...variables].some((slot) => slots.get(slot) !== "unread")) return false;
  const isLacking = (value: IrValueId): boolean => values.has(value);
  return instrs.every((instr) => {
    if (!directUses(instr).some(isLacking)) return true;
    const operation = dynamicOperationOf(instr);
    // Undefined equals no Number, as a NaN does not. It equals undefined.
    if (operation)
      return isOnNumbers(operation, numbers) && !(instr.kind === "dyn.eq" && operation.operands.every(isLacking));
    return convertedToNumber(instr) !== undefined || PASSES_ON.has(instr.kind) || arrays.writes.has(instr);
  });
}

/** What converts a value to a Number or a Boolean, or hands it on to where it is looked at again. */
const PASSES_ON: ReadonlySet<IrInstr["kind"]> = new Set(["slot.write", "if", "dyn.truthy"]);

/** The values and variables that may be an element that its array lacks. */
function lackingIn(instrs: readonly IrInstr[], { reads }: SteadyArrays) {
  const values = new Set<IrValueId>();
  const variables = new Set<number>();
  for (let size = -1; size !== values.size + variables.size; ) {
    size = values.size + variables.size;
    for (const instr of instrs) {
      if (instr.kind === "slot.write" && values.has(instr.value)) variables.add(instr.slotIndex);
      const isLacking =
        (instr.kind === "dyn.member_get" && reads.get(instr.result!)?.index !== undefined) ||
        (instr.kind === "slot.read" && variables.has(instr.slotIndex)) ||
        (instr.kind === "if" && (values.has(instr.thenValue) || values.has(instr.elseValue)));
      if (isLacking) values.add(instr.result!);
    }
  }
  return { values, variables };
}
