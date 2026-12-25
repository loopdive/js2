// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9249) The setters of %IteratorPrototype%'s accessors `constructor` (§27.1.4.1) and @@toStringTag (§27.1.4.14) in
 * the dynamic-value legalization. The realm's [[Set]] reaches them through the program's dispatcher.
 */
import { ITERATOR_PROTOTYPE_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { ITERATOR_PROTOTYPE_ACCESSORS, iteratorAccessorId } from "../../shared/contracts/iterator-members.js";
import { identityRung, type Algorithm } from "./dynamic-builtin-methods.js";
import { paddedArguments } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { namedKey } from "./dynamic-realm-calls.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, reachesIteratorConstructor, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { prototypeIgnoringSetter } from "./prototype-ignoring-setter.js";

const iteratorSetter =
  (name: (typeof ITERATOR_PROTOTYPE_ACCESSORS)[number][0]): Algorithm =>
  (b, call, result) => {
    const padded = paddedArguments(b, call.instr, call.args, 1);
    const symbol = b.fresh();
    const key =
      name === "constructor" ? namedKey(b, name) : { key: symbol, instrs: wellKnownSymbol(b, "toStringTag", symbol) };
    const home: Arm = (r) => b.realmIntrinsic(ITERATOR_PROTOTYPE_ID, r);
    return [...padded.instrs, ...prototypeIgnoringSetter(b, call, home, { name, ...key }, padded.values[0]!)(result)];
  };

/** A key names a setter only through a value of `Iterator` or an heir of its prototype. */
export const iteratorSetterRungs = (program: LegalizationProgram): BuiltinRung[] =>
  reachesIteratorConstructor(program)
    ? ITERATOR_PROTOTYPE_ACCESSORS.filter(([name]) => name === "constructor" || holdsFamily(program, "symbol")).map(
        ([name]) => identityRung(iteratorAccessorId("set", name), iteratorSetter(name), {}),
      )
    : [];
