// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Which functions a call or a `new` can run, over all the values that its callee can be.
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { only } from "../../../src/ir/analysis/object-flow/known.ts";
import type { AbstractObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { onlyBuiltIn } from "../../../src/ir/analysis/object-flow/only-built-in.ts";
import type { Answers } from "./answers.mts";

/** Stands for a function that the analysis cannot tell from others. */
const UNNAMED = Symbol("unnamed");

export function callTargets({ flow }: KnownTypes): Answers["targetsOf"] {
  /** What a call of the object runs: itself where it is one function, and nothing where the call throws. */
  const targetOf = (fn: AbstractObject, isNew: boolean): AbstractObject | typeof UNNAMED | undefined => {
    const { code } = fn;
    const canRun = code && (isNew ? code.construct !== undefined || code.create !== undefined : !code.isClass);
    if (!canRun) return undefined;
    const isOne = fn.isBuiltIn ? onlyBuiltIn(only(fn)) !== undefined : flow.madeWith(fn, "function") === fn;
    return isOne ? fn : UNNAMED;
  };

  return ({ types, open }, isNew) => {
    const targets = [...types].map((type) => (typeof type === "string" ? undefined : targetOf(type, isNew)));
    return {
      functions: targets.filter((target) => target !== undefined && target !== UNNAMED),
      hasUnnamed: open !== undefined || targets.includes(UNNAMED),
      mayThrow: open !== undefined || targets.includes(undefined),
    };
  };
}
