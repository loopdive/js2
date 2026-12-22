// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8397) %Iterator%'s [[Call]] and [[Construct]] (§27.1.3.1) in the dynamic-value legalization: a TypeError for a
 * call and for `new` of itself, else OrdinaryCreateFromConstructor of the other new.target. The program reaches it as
 * a value only, so it is told by identity.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { ITERATOR_ID } from "../../shared/contracts/iterator-members.js";
import { ITERATOR_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { createLinked, getPrototype, throwing, type FunctionOperationBuilders } from "./dynamic-function-operations.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { CARRIER, type Arm } from "./dynamic-value-chains.js";
import { reachesIteratorPrototype, type LegalizationProgram } from "./dynamic-value-kinds.js";

const ABSTRACT = "Abstract class Iterator not directly constructable";

/** The rung of its [[Call]], which only the realm's caller reaches; `new` of itself ends there too. */
export const iteratorConstructorRungs = (program: LegalizationProgram): BuiltinRung[] =>
  reachesIteratorPrototype(program)
    ? [
        {
          constructible: true,
          ids: [ITERATOR_ID],
          test: (b, { instr, callee }) =>
            identityTest(b, instr, ITERATOR_ID, callee, (r) => typeErrorAnswer(b, instr, ABSTRACT, r)),
        },
      ]
    : [];

/** Its [[Construct]] for `newTarget` where `target` is %Iterator%, else `otherwise`. */
export function constructIterator(
  b: FunctionOperationBuilders,
  instr: IrInstr,
  target: IrValueId,
  newTarget: IrValueId,
  otherwise: Arm,
): Arm {
  if (!reachesIteratorPrototype(b.program)) return otherwise;
  const heir: Arm = (r) => {
    const [prototype, root] = [b.fresh(), b.fresh()];
    return [
      ...getPrototype(b, newTarget, prototype),
      ...createLinked(b, instr, prototype, (s) => [
        ...b.realmIntrinsic(ITERATOR_PROTOTYPE_ID, root),
        realmCall("js.object.create-with-prototype", [root], s),
      ])(r),
    ];
  };
  const construct: Arm = (r) => {
    const itself = b.fresh();
    const abstract = throwing(b, ABSTRACT, (s) => b.intrinsic(instr, "js.value.undefined", [], s));
    return [
      b.intrinsic(instr, "js.value.strict_eq", [target, newTarget], itself),
      b.branch(itself, abstract, heir, r, CARRIER),
    ];
  };
  return builtinMethodChain(b, [() => identityTest(b, instr, ITERATOR_ID, target, construct)], otherwise, CARRIER);
}
