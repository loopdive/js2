// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { type AnyInstr, rewriteChildren, walkChildren } from "./instruction-walk.js";

/** `instr` with each label that it names itself, not one in it, as `target` of it. */
function relabelled(instr: AnyInstr, target: (label: number) => number): AnyInstr {
  switch (instr.op) {
    case "br":
    case "br_if":
    case "br_on_non_null":
    case "rethrow":
      return { ...instr, depth: target(instr.depth) };
    case "br_table":
      return { ...instr, targets: instr.targets.map(target), defaultDepth: target(instr.defaultDepth) };
    case "try_table":
      return { ...instr, catches: instr.catches.map((clause) => ({ ...clause, depth: target(clause.depth) })) };
    default:
      return instr;
  }
}

/**
 * A copy of `body` that stands in one block more than before, with its branches to the same places.
 * `own` counts the blocks between the new one and `body`.
 */
export function oneBlockDeeper<I extends AnyInstr>(body: readonly I[], own = 0): I[] {
  const deeper = (label: number): number => (label < own ? label : label + 1);
  return body.map((instr) =>
    rewriteChildren(relabelled(instr, deeper) as I, (children) => oneBlockDeeper(children, own + 1)),
  );
}

/** Whether a branch in `body` leads to `label`, as `body` counts them. */
export function branchesTo<I extends AnyInstr>(body: readonly I[], label: number): boolean {
  return body.some((instr) => {
    let found = false;
    relabelled(instr, (named) => {
      found ||= named === label;
      return named;
    });
    walkChildren(instr, (children) => {
      found ||= branchesTo(children, label + 1);
    });
    return found;
  });
}
