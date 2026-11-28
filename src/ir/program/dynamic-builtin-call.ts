// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7557) The body of the realm's built-in caller (`src/ir/realm-builtin-caller.ts`): the dispatcher's built-in arm
 * calls it with a built-in, the call's `this` (any value) and the call's argument vector. The body is one identity
 * ladder: (#7560) Function.prototype's `call`, `apply` and `bind` and a bound function where the source spells them
 * (`functionMethodRungs`), then every built-in a value of the program may be (`heldBuiltinRungs` that are
 * `heldAsValue`, the same algorithms a method call writes at its site); any other built-in is the run-time abort, as
 * it was before the caller existed.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { builtinMethodChain } from "./dynamic-builtin-methods.js";
import {
  CALL_ARGUMENTS,
  argumentOf,
  functionMethodRungs,
  type FunctionMethodBuilders,
} from "./dynamic-function-methods.js";
import { heldAsValue, heldBuiltinRungs, type BuiltinCall, type Call } from "./dynamic-prototype-methods.js";
import { CARRIER } from "./dynamic-value-types.js";

/** The most arguments a held built-in reads (`Object.defineProperty`'s three). */
const BUILTIN_ARGUMENTS = 3;

/** The legalized body `__ir_realm_builtin_call(callee, this, args)`, into the call's result. */
export function dynamicBuiltinCall(b: FunctionMethodBuilders, instr: Call): IrInstr[] {
  const [callee, receiver, vector] = instr.args as [IrValueId, IrValueId, IrValueId];
  const calls = b.program.objects.prototypeMethodNames.has("call");
  const reads = Array.from({ length: calls ? 1 + CALL_ARGUMENTS : BUILTIN_ARGUMENTS }, (_, index) =>
    argumentOf(b, vector, index),
  );
  const values = reads.map((read) => read.value);
  const call: BuiltinCall = { instr, receiver, args: values.slice(0, BUILTIN_ARGUMENTS), detached: true };
  const tests = [
    ...functionMethodRungs(b, call, callee, values, vector),
    ...heldBuiltinRungs(b, call, callee, true)
      .filter((rung) => heldAsValue(b, rung))
      .map((rung) => rung.test),
  ];
  return [
    ...reads.flatMap((read) => read.instrs),
    ...builtinMethodChain(b, tests, (r) => b.abort(instr, r), CARRIER)(instr.result!),
  ];
}
