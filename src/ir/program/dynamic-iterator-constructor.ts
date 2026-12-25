// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8397) %Iterator% (§27.1.3.1) in the dynamic-value legalization: a call and `new` of itself are the TypeError.
 * Where the program holds it as a value it is told by identity. Its [[Construct]] for another new.target is among the
 * other built-ins' (`dynamic-builtin-construction.ts`). (#9249) The setters of its prototype's two accessors (§27.1.4.1,
 * §27.1.4.14).
 */
import { ITERATOR_ID, type ITERATOR_PROTOTYPE_ACCESSORS } from "../../shared/contracts/iterator-members.js";
import { ITERATOR_PROTOTYPE_ID } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr } from "../core/nodes.js";
import { identityTest, type Algorithm } from "./dynamic-builtin-methods.js";
import { paddedArguments, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { namedKey, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import { prototypeIgnoringSetter } from "./prototype-ignoring-setter.js";
import type { Arm } from "./dynamic-value-chains.js";
import { reachesIteratorConstructor, type LegalizationProgram } from "./dynamic-value-kinds.js";

export const abstractIterator =
  (b: ObjectStaticBuilders, instr: IrInstr): Arm =>
  (r) =>
    typeErrorAnswer(b, instr, "Abstract class Iterator not directly constructable", r);

/** The rung of its [[Call]], which only the realm's caller reaches; `new` of itself ends there too. */
export const iteratorConstructorRungs = (program: LegalizationProgram): BuiltinRung[] =>
  reachesIteratorConstructor(program)
    ? [
        {
          constructible: true,
          ids: [ITERATOR_ID],
          test: (b, { instr, callee }) => identityTest(b, instr, ITERATOR_ID, callee, abstractIterator(b, instr)),
        },
      ]
    : [];

export const iteratorSetter =
  (name: (typeof ITERATOR_PROTOTYPE_ACCESSORS)[number][0]): Algorithm =>
  (b, call, result) => {
    const padded = paddedArguments(b, call.instr, call.args, 1);
    const symbol = b.fresh();
    const key =
      name === "constructor" ? namedKey(b, name) : { key: symbol, instrs: wellKnownSymbol(b, "toStringTag", symbol) };
    const home: Arm = (r) => b.realmIntrinsic(ITERATOR_PROTOTYPE_ID, r);
    return [...padded.instrs, ...prototypeIgnoringSetter(b, call, home, { name, ...key }, padded.values[0]!)(result)];
  };
