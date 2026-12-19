// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7686) The carrier join of a conditional's two lowered arms on the Prepared dynamic lane: when their types differ
 * and one is the dynamic carrier, the join is the carrier, and every arm not already on it boxes into it inside its
 * own branch buffer, so only the selected arm runs its box (#1820).
 */
import type { IrFunctionBuilder } from "../builder.js";
import { irTypeEquals } from "../core/types.js";
import type { IrInstr, IrType, IrValueId } from "../nodes.js";

/**
 * One lowered arm: its branch buffer, its value, and the box of a typed value onto the carrier (null: none). The box is
 * the front end's one carrier boundary for a stored value, so (#7909) a closure arm boxes as its function value.
 */
export interface ConditionalArm {
  readonly body: IrInstr[];
  readonly value: IrValueId;
  readonly box: (value: IrValueId) => IrValueId | null;
}

/** Whether arms of these types join on the carrier. */
export function joinsOnCarrier(whenTrue: IrType, whenFalse: IrType): boolean {
  return !irTypeEquals(whenTrue, whenFalse) && (whenTrue.kind === "dynamic" || whenFalse.kind === "dynamic");
}

/** `arm`'s value on the carrier, its box appended to its own buffer; null when a typed arm has no box. */
export function armOnCarrier(builder: IrFunctionBuilder, arm: ConditionalArm): IrValueId | null {
  if (builder.typeOf(arm.value).kind === "dynamic") return arm.value;
  const boxed: { value: IrValueId | null } = { value: null };
  arm.body.push(...builder.collectBodyInstrs(() => (boxed.value = arm.box(arm.value))));
  return boxed.value;
}
