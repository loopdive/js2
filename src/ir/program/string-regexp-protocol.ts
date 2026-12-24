// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9080) String.prototype.match, search and matchAll (§22.1.3.13-15) in a program that may replace their @@method:
 * the pattern's own method answers, else that of a RegExp made of the pattern.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { typeErrorAnswer } from "./dynamic-realm-calls.js";
import { regExpCreate } from "./dynamic-regexp-construction.js";
import type { Arm } from "./dynamic-value-chains.js";
import { argumentString } from "./string-operands.js";
import { bySymbolMethod } from "./string-symbol-protocol.js";

/** The flags of the RegExp each method makes of a pattern that lacks its @@method. */
const CREATED_FLAGS = { match: "", search: "", matchAll: "g" } as const;
export type RegExpStringMethod = keyof typeof CREATED_FLAGS;

/** RegExpCreate(`pattern`, `method`'s flags), or the abort of a pattern the run-time compiler does not take. */
export const createRegExpOf = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: RegExpStringMethod,
  pattern: IrValueId | undefined,
): Arm =>
  regExpCreate(b, instr, pattern, CREATED_FLAGS[method], (r) =>
    b.abort(instr, `String.prototype.${method} with a pattern outside the run-time compiler`, r),
  );

/** The call past RequireObjectCoercible, and past matchAll's check of a RegExp's flags. */
export function byPatternMethod(
  b: ObjectStaticBuilders,
  { instr, receiver, args: [pattern] }: BuiltinCall,
  method: RegExpStringMethod,
  result: IrValueId,
): IrInstr[] {
  const absent: Arm = (r) => typeErrorAnswer(b, instr, `RegExp.prototype[Symbol.${method}] is not a function`, r);
  const created: Arm = (r) => {
    const [subject, made] = [b.fresh(), b.fresh()];
    return [
      ...argumentString(b, instr, receiver, subject),
      ...createRegExpOf(b, instr, method, pattern)(made),
      ...bySymbolMethod(b, instr, method, made, [subject], absent, r),
    ];
  };
  return pattern === undefined
    ? created(result)
    : bySymbolMethod(b, instr, method, pattern, [receiver], created, result);
}
