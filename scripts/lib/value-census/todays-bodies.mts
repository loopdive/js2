// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The bodies of today's facts. They are what the statements of the facts run directly, so a statement that is
// missing leaves a body that nothing runs. A body without a context is described by the facts of the whole program.
import type { SealedCallable } from "../../../src/ir/classes/sealed-callables.ts";
import type { SealedFacts, SealedView } from "../../../src/ir/classes/sealed-facts.ts";
import { statingIn } from "./stated-facts.mts";
import type { Differs } from "./both-ways.mts";

/** The bodies that the statements of some code run, as `sealedFacts` collects them. */
function runIn({ accesses, choices, indexed, calls, addends, constructions, generalConstructions }: SealedView) {
  const reading = [
    ...accesses.values(),
    ...[...choices.values()].flatMap((names) => [...names.values()]),
    ...[...indexed.values()].flatMap(({ named }) => named),
  ];
  return [
    ...reading.flatMap(({ getters, setters }) => [...getters.values(), ...setters.values()]),
    ...[...calls.values()].flatMap(({ targets, after }) => [...targets.map(({ callable }) => callable), after]),
    ...[...addends.values()].flat().map(({ callable }) => callable),
    ...[...constructions.values()].map(({ callable }) => callable),
    ...generalConstructions.values(),
  ].filter((callable) => callable !== undefined);
}

export function ofBodies(facts: SealedFacts, differs: Differs): void {
  const run = new Set<SealedCallable>();
  const reach = (callable: SealedCallable): void => {
    if (run.has(callable)) return;
    run.add(callable);
    const view = callable.context && facts.bodies.get(callable);
    for (const next of [...(view ? runIn(view) : []), callable.before]) if (next) reach(next);
  };
  runIn(facts).forEach(reach);
  for (const { fn } of [...facts.bodies.keys()].filter((callable) => !run.has(callable)))
    differs(fn, "bodies: the facts have a body that none of their statements runs");
  for (const { fn } of [...run].filter((callable) => !facts.bodies.has(callable)))
    differs(fn, "bodies: a statement of the facts runs code that they have no body for");
  const whole = statingIn(facts);
  for (const [{ fn, context }, view] of facts.bodies) {
    const others = context ? [] : [...statingIn(view)].filter(([part, stated]) => whole.get(part) !== stated);
    for (const [part] of others)
      differs(fn, `bodies: a body without a context has other ${part} than the whole program`);
  }
}
