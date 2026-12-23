// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8411) RegExp.prototype[@@matchAll] (§22.2.6.9) and String.prototype.matchAll (§22.1.3.14), which make a RegExp
 * String iterator (`regexp-string-iterator.ts`) over a copy of the RegExp.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REGEXP_ID } from "../../runtime/contracts/native-realm-catalog.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { lengthNumber } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { speciesConstructor } from "./dynamic-promise-capability.js";
import { getNamed, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { regExpCreate } from "./dynamic-regexp-construction.js";
import { NO_EXEC_RESULT, methodAbort, regexpSymbolMethod } from "./dynamic-regexp-test.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, mayReplaceSymbolMethod, objectKinds } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";
import { hasDefaultRegExpMatch, requireGlobal } from "./is-regexp.js";
import { flagsString, setLastIndex } from "./regexp-global-match.js";
import { overSpeciesCopy } from "./regexp-species.js";
import { createRegExpStringIterator } from "./regexp-string-iterator.js";
import { argumentString } from "./string-operands.js";
import { bySymbolMethod } from "./string-symbol-protocol.js";

const METHOD = "String.prototype.matchAll";

/** Steps 4-12 of @@matchAll over the object `regexp` and the string `subject`. */
const matchAll =
  (b: ObjectStaticBuilders, instr: IrInstr, regexp: IrValueId, subject: IrValueId): Arm =>
  (result) => {
    const [ctor, flags, last, length, boxed] = Array.from({ length: 5 }, b.fresh);
    const lastIndex = getNamed(b, regexp, "lastIndex", last);
    const iterate =
      (matcher: IrValueId): Arm =>
      (r) => [
        ...lastIndex.instrs,
        lastIndex.get,
        ...lengthNumber(b, instr, last, length),
        b.intrinsic(instr, "js.number.box", [length], boxed),
        ...setLastIndex(b, matcher, lastIndex.key, boxed),
        ...createRegExpStringIterator(b, matcher, subject, flags, r),
      ];
    return [
      ...speciesConstructor(b, instr, regexp, ctor, REGEXP_ID),
      ...flagsString(b, instr, regexp, flags),
      ...overSpeciesCopy(b, instr, "RegExp.prototype[Symbol.matchAll]", ctor, [regexp, flags], iterate)(result),
    ];
  };

/** RegExp.prototype[@@matchAll] as the realm's function. */
export const regexpSymbolMatchAll = regexpSymbolMethod("matchAll", (b, { instr, receiver }, subject) =>
  matchAll(b, instr, receiver, subject),
);

/**
 * String.prototype.matchAll past RequireObjectCoercible: an object's flags must hold `g` where it is a RegExp, and its
 * @@matchAll answers; where it has none, and for a primitive, a global RegExp made of the argument does.
 */
export function stringMatchAll(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [regexp],
  } = call;
  if (!holdsFamily(b.program, "regexpStringIterator")) return methodAbort(b, instr, METHOD)(NO_EXEC_RESULT)(result);
  const replaceable = mayReplaceSymbolMethod(b.program.objects, "matchAll");
  const created: Arm = (r) => {
    const [subject, made] = [b.fresh(), b.fresh()];
    const outside = methodAbort(b, instr, METHOD)("with a pattern outside the run-time compiler");
    const absent: Arm = (s) => typeErrorAnswer(b, instr, "RegExp.prototype[Symbol.matchAll] is not a function", s);
    return [
      ...argumentString(b, instr, receiver, subject),
      ...regExpCreate(b, instr, regexp, "g", outside)(made),
      ...(replaceable
        ? bySymbolMethod(b, instr, "matchAll", made, [subject], absent, r)
        : matchAll(b, instr, made, subject)(r)),
    ];
  };
  if (regexp === undefined || objectKinds(b.kinds.kindsOf(regexp)).length === 0) return created(result);
  const inherits = b.fresh();
  const own: Arm = (r) => {
    const subject = b.fresh();
    return [...argumentString(b, instr, receiver, subject), ...matchAll(b, instr, regexp, subject)(r)];
  };
  return [
    ...requireGlobal(b, instr, METHOD, regexp),
    ...(replaceable
      ? bySymbolMethod(b, instr, "matchAll", regexp, [receiver], created, result)
      : [...hasDefaultRegExpMatch(b, instr, regexp, inherits), b.branch(inherits, own, created, result, CARRIER)]),
  ];
}
