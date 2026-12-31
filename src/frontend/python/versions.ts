// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The program's own functions that have parameters or a result without a type. Every combination of argument types gets a version of
 * its own, which is typed as if the program declared these. Where that cannot be, the version for CPython's objects
 * takes any arguments. `PythonModule` keeps the versions beside its other functions.
 */
import { PythonCompileError } from "./diagnostics.js";
import type { PythonBody } from "./body.js";
import { derived } from "./derived.js";
import { returnsValue } from "./names.js";
import type { Expression, FunctionDefinition } from "./syntax.js";
import type { ValueType } from "./types.js";

/** Thrown where the types depend on the result of a function that is being found out. */
export const UNFINISHED: unique symbol = Symbol("unfinished");

/** One function gets no more versions than that: its types could grow with every call. */
export const MAX_VERSIONS = 8;

/** Whether the program leaves out the type of a parameter or of what the function returns. */
export const isUntyped = ({ parameters, returns, body }: FunctionDefinition): boolean =>
  parameters.some(({ annotation }) => !annotation) || (!returns && returnsValue(body));

/** The code of `definition` for the version `key` alone, since what is found out about code is kept by its parts. */
export function codeOfVersion(definition: FunctionDefinition, key: string): FunctionDefinition {
  const versions = derived(definition, () => new Map<string, FunctionDefinition>());
  let found = versions.get(key);
  if (!found) versions.set(key, (found = structuredClone(definition)));
  return found;
}

/** Whether `value` is a call that surely returns None, whose types can still be found out. */
export function givesNothing(body: PythonBody, value: Expression | undefined): boolean {
  if (value?.kind !== "call") return false;
  let isNothing = false;
  try {
    body.builder.dryRun(() => {
      isNothing = body.ownership.within(() => body.callFunction(value)) === undefined;
    });
  } catch (thrown) {
    // Only an object can stand for the value all the same. Without one, a second try would double the time at each level of
    // functions that return a call.
    if (!body.objects || (thrown !== UNFINISHED && !(thrown instanceof PythonCompileError))) throw thrown;
  }
  return isNothing;
}

/** The types of what a version returns, as far as they do not depend on a function that is being found out. */
export function resultTypes(body: PythonBody, value: Expression): readonly ValueType[] {
  try {
    return [body.value(value).type];
  } catch (thrown) {
    if (thrown !== UNFINISHED) throw thrown;
    if (value.kind === "conditional") return [value.whenTrue, value.whenFalse].flatMap((arm) => resultTypes(body, arm));
    if (value.kind === "and" || value.kind === "or")
      return [value.left, value.right].flatMap((arm) => resultTypes(body, arm));
    return [];
  }
}
