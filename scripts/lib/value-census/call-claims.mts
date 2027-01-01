// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the answers claim of a call or a `new` when the program runs: the function that runs is one of the
// targets that `targetsOf` names.
import type { AbstractObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import { isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { ts } from "../../../src/ts-api.ts";
import { spelledText } from "../run-values.mts";
import { HOLDS, isNullish, named, type Probe, type Seen, UNTOLD } from "./probes.mts";
import { atMember, type Checking, lookedUp, reaches, RUNS } from "./run-members.mts";
import { WRAPS } from "./run-watch.mts";

type Call = ts.CallExpression | ts.NewExpression;
/** Undefined where the run cannot tell. */
type IsTarget = (fn: Function) => boolean | undefined;

export function callClaims({
  known,
  answers,
  births,
  realm,
}: Checking): (call: Call, callee: ts.Expression) => readonly Probe[] {
  /** Undefined where the run has no text of a target: it is of a library, or only the compiler has it. */
  const targetTest = (functions: readonly AbstractObject[]): IsTarget | undefined => {
    const own = functions.filter((fn) => !fn.isBuiltIn).map(({ origin }) => origin.at as ts.Node);
    if (own.some((code) => !realm.runs(code) || !realm.original(code))) return undefined;
    const texts = new Set(own.map((code) => spelledText(realm.textOf(code), WRAPS)));
    const builtIns = functions.filter((fn) => fn.isBuiltIn).map((fn) => births.of(fn));
    return (fn) => {
      const code = births.makerOf(fn);
      // No expression gives a method, so the run knows it by its text alone: two of one text are one to it.
      const isOwn = code ? own.includes(code) : texts.has(spelledText(String(fn), WRAPS));
      return isOwn || builtIns.includes(fn) || (builtIns.includes(undefined) ? undefined : false);
    };
  };

  /** The value that is called, where the run can hand it over: at its expression, or from its receiver. */
  const atCallee = (call: Call, callee: ts.Expression, see: (fn: unknown) => Seen): readonly Probe[] => {
    // `new` takes its constructor from any expression, and a call only from a name: a method needs its receiver.
    const isSeen = ts.isNewExpression(call)
      ? realm.original(callee) !== undefined
      : !isAccess(callee) && realm.sees(callee);
    if (isSeen) return [{ at: callee, see }];
    if (!isAccess(callee)) return [];
    return atMember(realm, callee, (receiver, key) => {
      // The read of the method is the access's to answer for: where it throws, there is no call.
      const method = isNullish(receiver) ? undefined : lookedUp(realm, receiver, key)?.has;
      // What a getter gives is not known without running it a second time.
      if (isNullish(receiver) || (method && !("value" in method))) return UNTOLD;
      return see(method?.value);
    });
  };

  return (call, callee) => {
    const value = known.expression(callee);
    const { functions, hasUnnamed, mayThrow } = answers.targetsOf(value, ts.isNewExpression(call));
    const isTarget = hasUnnamed && mayThrow ? undefined : targetTest(functions);
    if (!isTarget) return [];
    return atCallee(call, callee, (fn) => {
      if (!reaches(value)) return RUNS;
      if (typeof fn !== "function") return mayThrow ? UNTOLD : `is ${named(fn)}, no function`;
      const told = hasUnnamed ? undefined : isTarget(fn);
      return told === undefined ? UNTOLD : told ? HOLDS : "runs another function";
    });
  };
}
