// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamedOf, objectOperation } from "./dynamic-object-operations.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { CARRIER, numberConst, statementIf } from "./dynamic-value-types.js";
import type { Arm } from "./dynamic-value-chains.js";
import { setLastIndex } from "./regexp-global-match.js";

/** RegExp.prototype[@@search]: restore lastIndex after normal completion, before reading the result's index. */
export function regexpSearchResult(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  exec: Arm,
  result: IrValueId,
): IrInstr[] {
  const [previous, current, zero, boxed, atZero, same, matched, missing] = Array.from({ length: 8 }, b.fresh);
  const last = getNamedOf(b, regexp, "lastIndex", previous);
  return [
    ...last.instrs,
    last.get,
    numberConst(0, zero),
    b.intrinsic(instr, "js.number.box", [zero], boxed),
    realmCall("js.object.same-value", [previous, boxed], atZero),
    statementIf(atZero, [], setLastIndex(b, regexp, last.key, boxed)),
    ...exec(matched),
    objectOperation(b, "get", [regexp, last.key, regexp], current),
    realmCall("js.object.same-value", [current, previous], same),
    statementIf(same, [], setLastIndex(b, regexp, last.key, previous)),
    ...b.anyKind(instr, ["null"], matched, missing),
    b.branch(
      missing,
      (r) => {
        const minusOne = b.fresh();
        return [numberConst(-1, minusOne), b.intrinsic(instr, "js.number.box", [minusOne], r)];
      },
      (r) => {
        const index = getNamedOf(b, matched, "index", r);
        return [...index.instrs, index.get];
      },
      result,
      CARRIER,
    ),
  ];
}
