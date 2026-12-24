// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER } from "./dynamic-value-types.js";

/** (#8903) §22.2.5.1 RegExp.escape: a TypeError for anything but a primitive String, which nothing converts. */
export function regexpEscape(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const input = args[0];
  const noString: Arm = (r) => typeErrorAnswer(b, instr, "RegExp.escape requires a string", r);
  if (input === undefined) return noString(result);
  const isString = b.holds(instr, input, ["string"]);
  const escaped: Arm = (r) => [realmCall("js.object.regexp-escape", [input], r)];
  return [...isString.instrs, b.branch(isString.cond, escaped, noString, result, CARRIER)];
}
