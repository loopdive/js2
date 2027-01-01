// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Today's facts about calls, `new` and `instanceof`, held against the answers: which functions run, and
// which objects pass the test.
import { objectsOf } from "../../../src/ir/analysis/object-flow/known.ts";
import type { SealedCallable } from "../../../src/ir/classes/sealed-callables.ts";
import type { SealedConstruction, SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import type { SealedInstanceTest } from "../../../src/ir/classes/sealed-instance-tests.ts";
import type { SealedCall } from "../../../src/ir/classes/sealed-invocations.ts";
import type { ts } from "../../../src/ts-api.ts";
import { calleeOf } from "./questions.mts";
import { type Comparison, isCallable, sameFields } from "./todays-structs.mts";

export interface CallComparison {
  /** `accesses`: those of the code around the call. */
  ofCall(node: ts.CallExpression, call: SealedCall, accesses: SealedView["accesses"]): void;
  /** `node`: the `new`, as for the next. */
  ofConstruction(node: ts.Node, construction: SealedConstruction): void;
  ofGeneralConstruction(node: ts.Node, callable: SealedCallable): void;
  ofInstanceTest(node: ts.BinaryExpression, test: SealedInstanceTest): void;
}

export function callComparison({ known, answers, structs, differs, saysMore }: Comparison): CallComparison {
  const constructorsOf = (node: ts.Node) =>
    answers.targetsOf(known.expression((node as ts.NewExpression).expression), true);
  return {
    ofCall(node, call, accesses) {
      const { functions, hasUnnamed, mayThrow } = answers.targetsOf(known.expression(calleeOf(node, known)), false);
      const targets = call.targets.map(({ callable }) => callable);
      if (!targets.every((callable) => functions.some((fn) => isCallable(fn, callable))))
        differs(node, "the facts call a function that the answers do not name");
      // What other values run is beside the point.
      if (call.access && accesses.get(call.access)?.hasOtherReceivers) return;
      if (hasUnnamed || !functions.every((fn) => targets.some((callable) => isCallable(fn, callable))))
        differs(node, "the answers name a function that the facts do not call");
      const canLack = call.lacksMethod !== "never" || call.place !== undefined;
      if (mayThrow && !canLack) differs(node, "the callee can be no function");
      if (canLack && !mayThrow) saysMore(node, "the callee is always a function");
    },
    ofConstruction(node, { maker, callable }) {
      const [instance] = objectsOf(known.expression(node as ts.NewExpression));
      if (!instance || structs.structOf(instance) !== maker) differs(node, "makes no instance of the struct");
      const { functions, hasUnnamed, mayThrow } = constructorsOf(node);
      const [fn, ...others] = functions;
      if (hasUnnamed || others.length > 0 || fn?.origin.at !== maker.layout.declaration)
        differs(node, "runs another constructor");
      else if (callable && (mayThrow || !isCallable(fn, callable))) differs(node, "has no direct call");
    },
    // The facts run the code of one function on a general object: the answers have to name that function alone.
    ofGeneralConstruction(node, callable) {
      const { functions, hasUnnamed } = constructorsOf(node);
      const [fn, ...others] = functions;
      if (hasUnnamed || others.length > 0 || !fn || !isCallable(fn, callable))
        differs(node, "the facts run one constructor directly, and the answers name another or several");
    },
    // Both read `sealedInstanceTests`, the facts for their structs and the answers for every object with a form: that
    // they agree shows that the structs are among these objects, with their layouts, and not that the function is right.
    ofInstanceTest(node, { passing, others }) {
      const said = answers.instanceTest(node);
      const layouts = (said?.passing ?? []).flatMap((form) => (form.form === "fields" ? [form.layout] : []));
      if (!passing.every((maker) => layouts.some((layout) => sameFields(layout, maker.layout))))
        differs(node, "a struct passes, which is none of the objects that pass in the answers");
      if (said?.others === others) return;
      // The answers tell more objects from the rest, so they can know of the rest what the facts leave to a walk.
      const note = others === "maybe" && said ? saysMore : differs;
      note(node, `other values: ${others}, and ${said?.others ?? "no answer"} in the answers`);
    },
  };
}
