// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers claim of a call or a `new` when the program runs: the function that runs is one of the
// targets that `targetsOf` names.
import type { AbstractObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { ts } from "../../../src/ts-api.ts";
import { isNative, runsFor } from "../run-values.mts";
import type { Checking } from "./checking.mts";
import { type Held, HOLDS, named, reaches, RUNS, type Seen, UNSEEN, UNTOLD } from "./probes.mts";
import { atRead } from "./run-members.mts";

type Call = ts.CallExpression | ts.NewExpression;

/** Why the language throws for the callee without running a function; undefined where it runs one. */
function whyThrows(fn: unknown, isNew: boolean): string | undefined {
  if (typeof fn !== "function") return `is ${named(fn)}, no function`;
  return runsFor(fn, isNew) ? undefined : `is a function that ${isNew ? "`new`" : "a call"} throws for`;
}
/** Undefined where the run cannot tell. */
type IsTarget = (fn: Function) => boolean | undefined;

export function callClaims({ known, answers, births, realm }: Checking): (call: Call, callee: ts.Expression) => Held {
  /** Undefined where the run does not have the code of a target: it is of a library, or only the compiler has it. */
  const targetTest = (functions: readonly AbstractObject[]): IsTarget | undefined => {
    const own = functions.filter((fn) => !fn.isBuiltIn).map(({ origin }) => origin.at as ts.Node);
    if (own.some((code) => !realm.runs(code) || !realm.original(code))) return undefined;
    const builtIns = functions.filter((fn) => fn.isBuiltIn).map((fn) => births.of(fn));
    return (fn) => {
      const code = births.makerOf(fn);
      if (code) return own.includes(code);
      if (builtIns.includes(fn)) return true;
      // A function of the program that the run did not see made is not told from a target.
      return isNative(fn) && !builtIns.includes(undefined) ? false : undefined;
    };
  };

  /** The value that is called, where the run can hand it over: at its expression, or from its receiver. */
  const atCallee = (call: Call, callee: ts.Expression, see: (fn: unknown) => Seen): Held => {
    // `new` takes its constructor from any expression, and a call only from a name: a method needs its receiver.
    const isSeen = ts.isNewExpression(call)
      ? realm.original(callee) !== undefined
      : !isAccess(callee) && realm.sees(callee);
    if (isSeen) return [{ at: callee, see }];
    // The read of the method is the access's to answer for: where it throws, there is no call.
    return isAccess(callee) ? atRead(realm, callee, see) : UNSEEN;
  };

  return (call, callee) => {
    const value = known.expression(callee);
    const isNew = ts.isNewExpression(call);
    const { functions, hasUnnamed, mayThrow } = answers.targetsOf(value, isNew);
    if (hasUnnamed && mayThrow) return [];
    const isTarget = targetTest(functions);
    if (!isTarget) return UNSEEN;
    return atCallee(call, callee, (fn) => {
      if (!reaches(value)) return RUNS;
      const throws = whyThrows(fn, isNew);
      if (throws) return mayThrow ? UNTOLD : throws;
      const told = hasUnnamed ? undefined : isTarget(fn as Function);
      return told === undefined ? UNTOLD : told ? HOLDS : "runs another function";
    });
  };
}
