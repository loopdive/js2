// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The program's own functions that have parameters without types. Every combination of argument types gets a version of
 * its own, which is typed as if the program declared these. Where that cannot be, the version for CPython's objects
 * takes any arguments.
 */
import type { PythonBody, PythonValue } from "./body.js";
import { derived } from "./derived.js";
import { PythonCompileError } from "./diagnostics.js";
import type { ObjectKnowledge } from "./objects/knowledge.js";
import type { Expression, FunctionDefinition } from "./syntax.js";
import type { ResultType, ValueType } from "./types.js";

/** Thrown where the types depend on the result of a function that is being found out. */
export const UNFINISHED: unique symbol = Symbol("unfinished");

/** One function gets no more versions than that: its types could grow with every call. */
export const MAX_VERSIONS = 8;

export const isUntyped = ({ parameters }: FunctionDefinition): boolean =>
  parameters.some(({ annotation }) => !annotation);

/** The code of `definition` for the version `key` alone, since what is found out about code is kept by its parts. */
export function codeOfVersion(definition: FunctionDefinition, key: string): FunctionDefinition {
  const versions = derived(definition, () => new Map<string, FunctionDefinition>());
  let found = versions.get(key);
  if (!found) versions.set(key, (found = structuredClone(definition)));
  return found;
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
