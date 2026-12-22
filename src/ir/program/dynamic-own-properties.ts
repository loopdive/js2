// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8586) The visit of an object's own enumerable properties in [[OwnPropertyKeys]] order, Symbols included. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { elementAt, lengthOfArrayLike } from "./dynamic-array-like.js";
import { indexLoop } from "./dynamic-index-loop.js";
import type { ValueStep } from "./dynamic-iterator-protocol.js";
import { computedMemberAccess } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT } from "./dynamic-value-kinds.js";
import { CARRIER, numberConst, statementIf } from "./dynamic-value-types.js";
import { ownKeyList } from "./own-property-guards.js";

/**
 * `step` with the value (Get) and the property key of each own property of `source` that is still there and enumerable
 * when its turn comes, for `what`, whose TypeError a `source` that is no object is. The keys are listed once, before
 * the first step.
 */
export function forEachEnumerableOwn(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  source: IrValueId,
  what: string,
  step: ValueStep,
): IrInstr[] {
  const visit = (keys: IrValueId, position: IrValueId): IrInstr[] => {
    const [key, enumerable, value] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      ...elementAt(b, keys, position, key),
      ...b.selectorCall("js.object.has-own", [source, key], 1, enumerable),
      statementIf(enumerable, [
        ...computedMemberAccess(b.memberAccess, { instr, recv: source, key, mode: { kind: "read" } }, value),
        ...step(value, key),
      ]),
    ];
  };
  const object: Arm = (r) => {
    const [keys, zero, count] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      ...ownKeyList(b, instr, b.program, source, "js.object.own-keys")(keys),
      ...lengthOfArrayLike(b, instr, keys, count).instrs,
      numberConst(0, zero),
      ...indexLoop(b, `${what} key`, zero, count, (position) => visit(keys, position)),
      b.intrinsic(instr, "js.value.undefined", [], r),
    ];
  };
  return b.splitKinds(
    instr,
    source,
    (kind) => IS_OBJECT[kind],
    object,
    () => (r) => typeErrorAnswer(b, instr, `${what} called on non-object`, r),
    b.fresh(),
    CARRIER,
  );
}
