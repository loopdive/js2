// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8397) %Iterator% (§27.1.3.1) in the dynamic-value legalization: a call and `new` of itself are the TypeError. The
 * program reaches it as a value only, so it is told by identity. Its [[Construct]] for another new.target is among the
 * other built-ins' (`dynamic-builtin-construction.ts`).
 */
import { ITERATOR_ID } from "../../shared/contracts/iterator-members.js";
import type { IrInstr } from "../core/nodes.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { typeErrorAnswer } from "./dynamic-realm-calls.js";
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
