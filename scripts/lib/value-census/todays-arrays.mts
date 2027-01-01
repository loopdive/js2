// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Today's facts about the proven arrays at accesses, held against the answers: the kind of the array that
// stands before the dot or the bracket, or that a pattern takes apart. Both ways, at every access of the code.
import type { Known } from "../../../src/ir/analysis/object-flow/known.ts";
import { takenApart } from "../../../src/ir/analysis/object-flow/pattern-parts.ts";
import { type Access, isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import type { SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import type { Places } from "../../../src/ir/classes/sealed-places.ts";
import { ts } from "../../../src/ts-api.ts";
import { FIELDS } from "./stated-facts.mts";
import { bothWays, differing } from "./both-ways.mts";
import type { Comparison } from "./todays-structs.mts";

export const arrayComparison =
  ({ known, answers, differs }: Comparison) =>
  ({ arrays }: SealedView, { accesses, parts }: Places): void => {
    /** A typed array is stated as its memory, and not here. */
    const arrayOf = (value: Known | undefined) => {
      const type = value && answers.typeOf(value);
      if (type?.kind !== "array" || type.form === "typed") return undefined;
      return { form: type.form, elements: type.elements, mayBeNullish: type.nullable !== "never" };
    };
    const arrayAt = (node: Access | ts.BindingElement) => {
      if (isAccess(node)) return arrayOf(known.expression(node.expression));
      return arrayOf(ts.isArrayBindingPattern(node.parent) ? takenApart(node.parent, known) : undefined);
    };
    bothWays(differs, "arrays.accesses", [...accesses, ...parts], arrays.accesses, arrayAt, (stated, implied) =>
      differing(FIELDS["arrays.accesses"], stated, implied),
    );
  };
