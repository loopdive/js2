// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 Fa) The function-value projection as the dynamic-value legalization meets it: the front end puts a packed
 * callable into the dynamic value with a call of `__ir_dyn_call_box` (`functionObjectDynamicValue`), and on the
 * Prepared path that call is the packed callable's own externref (`dynamic-value-legalization.ts`), of the function
 * kind (`carrierKindOf`).
 */
import { irGlobalBindingKey } from "../core/global-binding-keys.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { IR_DYN_CALL_BOX_FN } from "../../shared/contracts/dynamic-call-helpers.js";

/** The value the projection puts into the dynamic value, if `instr` is that projection. */
export function functionValueOperand(instr: IrInstr | undefined): IrValueId | undefined {
  return instr?.kind === "call" && instr.target.binding.kind === "runtime" && instr.target.name === IR_DYN_CALL_BOX_FN
    ? instr.args[0]
    : undefined;
}

/** A source binding connects a closure allocation to construction or a forwarded call across
 * independently lowered functions. It predicts a target, never a stable value.
 * The guarded method planner rejects multiple allocations and checks identity
 * on the actual closure before calling its entry. */
export function sourceEntryCandidate(op: IrInstr | undefined): string | undefined {
  return (op?.kind === "global.get" || op?.kind === "global.set") && op.target.binding.kind === "source"
    ? "source-entry|" + irGlobalBindingKey(op.target.binding)
    : undefined;
}

/** Follow only the pack produced by emitCallablePack. An existing method hint takes priority. */
export function projectedClosure(
  value: IrValueId,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
): IrValueId | undefined {
  const packed = functionValueOperand(definitions.get(value));
  if (packed === undefined) return;
  const pack = definitions.get(packed);
  if (pack?.kind !== "coerce.to_externref" || pack.resultType?.kind !== "callable") return;
  const closure = definitions.get(pack.value);
  if (closure?.kind === "closure.new" && !closure.prototypeMethod) return pack.value;
}
