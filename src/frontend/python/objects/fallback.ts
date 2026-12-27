// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The seam between the typed translation and CPython's objects: these take what that one refuses. */
import type { PythonBody } from "../body.js";
import { PythonCompileError } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { TRANSLATE_AGAIN } from "./knowledge.js";

/** What `typed` gives for `at`, or `withObjects` in a program that can have objects if the types do not allow that. */
export function typedOr<T>({ objects, module }: PythonBody, at: Node, typed: () => T, withObjects: () => T): T {
  if (!objects || module.isPrelude) return typed();
  const { knowledge } = objects;
  const reason = knowledge.reasonFor(at);
  try {
    return reason ? withObjects() : typed();
  } catch (error) {
    if (!(error instanceof PythonCompileError)) throw error;
    // Objects do not help either, so the program gets to hear what is wrong with the types.
    if (reason) throw reason;
    if (knowledge.missesTypes) throw error;
    // The code that is there already cannot stay.
    if (knowledge.refuseTypes(at, error)) throw TRANSLATE_AGAIN;
    throw error;
  }
}
