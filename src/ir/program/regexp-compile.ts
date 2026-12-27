// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8423) RegExp.prototype.compile (Annex B.2.4.1): RegExpInitialize of a RegExp that exists. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { copyRegExp, initializeRegExp } from "./dynamic-regexp-construction.js";
import { namedKey, realmCall, typeErrorAnswer, unlessUndefined } from "./dynamic-realm-calls.js";
import { isRealmRegExp } from "./is-regexp.js";
import { requireRegExp } from "./dynamic-regexp-test.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import { setLastIndex } from "./regexp-global-match.js";

const METHOD = "RegExp.prototype.compile";

/**
 * The initialized RegExp is a new one, whose matcher the receiver takes when nothing can throw any more but the write
 * of `lastIndex`. (#9735) A receiver made for a subclass or by another realm is refused, as one without
 * [[LegacyFeaturesEnabled]] (the legacy RegExp features proposal, which engines ship).
 */
export function regexpCompile(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [pattern, flags],
  } = call;
  const incompatible =
    (reason: string): Arm =>
    (r) =>
      typeErrorAnswer(b, instr, `${METHOD} ${reason}`, r);
  const strings = initializeRegExp(b, instr, pattern, flags);
  const slots =
    (held: IrValueId): Arm =>
    (r) =>
      unlessUndefined(
        b,
        instr,
        flags,
        {
          absent: copyRegExp(b, instr, held, undefined),
          present: () => incompatible("with a RegExp takes no flags"),
        },
        r,
        CARRIER,
      );
  const made: Arm =
    pattern === undefined ? strings : (r) => requireRegExp(b, instr, pattern, slots(pattern), strings, r);
  const recompile: Arm = (r) => {
    const [initialized, adopted, zero, start] = Array.from({ length: 4 }, b.fresh);
    const last = namedKey(b, "lastIndex");
    return [
      ...made(initialized),
      realmCall("js.object.regexp-adopt-matcher", [receiver, initialized], adopted),
      ...last.instrs,
      numberConst(0, zero),
      b.intrinsic(instr, "js.number.box", [zero], start),
      ...setLastIndex(b, receiver, last.key, start),
      carried(adopted, r),
    ];
  };
  const recompiles = b.fresh();
  return [
    ...isRealmRegExp(b, instr, receiver, recompiles, "js.object.regexp-recompiles"),
    b.branch(recompiles, recompile, incompatible("requires a RegExp that the realm's RegExp made"), result, CARRIER),
  ];
}
