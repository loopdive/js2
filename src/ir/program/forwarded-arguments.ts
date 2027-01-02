// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9364) `f.apply(x, arguments)`: an arguments object or rest array that nothing but one such call reads. The call passes
 * the vector the object is made of, and only another function than %Function.prototype.apply% gets an object, made
 * at the call.
 */
import { forEachNestedBuffer, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { closureMethodArity } from "../core/closure-invocation-callables.js";
import { isLoop } from "../core/node-questions.js";
import { ARGUMENT_ARRAY_HELPER, isRuntimeCall } from "./dynamic-realm-calls.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { methodNameOfCall, uncoerced } from "./dynamic-prototype-methods.js";
import type { Call } from "./builtin-method-algorithms.js";

export interface ForwardedArguments {
  /** The creation of the object an operand of `apply` is, by that operand. */
  readonly creations: ReadonlyMap<IrValueId, Call>;
  /** The values no other instruction reads: the operands, and the objects where a coercion lies between. */
  readonly consumed: ReadonlySet<IrValueId>;
}

/** The arguments objects of `fn` that one `apply` outside of every loop takes: a second call could tell a new object. */
export function forwardedArguments(
  fn: IrFunction,
  program: LegalizationProgram,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  useCounts: ReadonlyMap<IrValueId, number>,
): ForwardedArguments {
  const creations = new Map<IrValueId, Call>();
  const consumed = new Set<IrValueId>();
  if (!program.sharedBuiltinCaller || !program.objects.functions) return { creations, consumed };
  const visit = (instr: IrInstr): void => {
    if (isLoop(instr)) return;
    forEachNestedBuffer(instr, (buffer) => buffer.forEach(visit));
    if (instr.kind !== "call" || instr.args.length !== 4 || closureMethodArity(instr.target.name) !== 2) return;
    if (methodNameOfCall(instr, definitions) !== "apply") return;
    const list = instr.args[3]!;
    const object = uncoerced(list, definitions);
    const creation = definitions.get(object);
    if (creation?.kind !== "call" || useCounts.get(list) !== 1 || useCounts.get(object) !== 1) return;
    if (creation.target.name !== "js.object.create-arguments" && !isRuntimeCall(creation, ARGUMENT_ARRAY_HELPER))
      return;
    creations.set(list, creation);
    consumed.add(list).add(object);
  };
  for (const { instrs } of fn.blocks) instrs.forEach(visit);
  return { creations, consumed };
}
