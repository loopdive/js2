// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8040) The Promise constructor (§27.2.3.1) of the dynamic-value legalization. The realm holds Promise's identity and
 * shape (its catalog rows); a promise's state, its resolving functions and the job queue are not modelled yet, so a
 * `new Promise(executor)` that reaches CreateResolvingFunctions is the run-time abort. Its TypeErrors precede that step
 * and are answered here.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { typeErrorAnswer, type RealmConstruction } from "./dynamic-realm-calls.js";
import { CARRIER } from "./dynamic-value-types.js";

/** `new Promise(executor)` or `Promise(executor)` at `instr`, into its result. */
export function dynamicPromiseConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  if (instr.kind !== "dyn.construct")
    return typeErrorAnswer(b, instr, "Promise constructor cannot be invoked without 'new'", result);
  const notCallable = (r: IrValueId) => typeErrorAnswer(b, instr, "Promise resolver is not a function", r);
  const [executor] = args;
  if (executor === undefined) return notCallable(result);
  const callable = b.holds(instr, executor, ["function"]);
  return [
    ...callable.instrs,
    b.branch(
      callable.cond,
      (r) => b.abort(instr, "new Promise(executor) needs the realm's promise states and job queue", r),
      notCallable,
      result,
      CARRIER,
    ),
  ];
}
