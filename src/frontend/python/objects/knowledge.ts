// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program needs CPython's objects for, as far as its translation has found that out. A list of numbers can turn
 * out to hold a text far behind the place that made it, so a program is translated again until nothing new comes up.
 */
import { parsePython } from "../parser.js";
import { PRELUDE } from "../prelude.js";
import type { PythonCompileError } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { OBJECT_PRELUDE } from "./prelude.js";

/** Thrown where what was found out makes the rest of the translation useless. */
export const TRANSLATE_AGAIN: unique symbol = Symbol("translate again");

/** What the variables of a module are known under, beside those of its functions. */
export const MODULE = "module";

export class ObjectKnowledge {
  /** The support code, whose expressions are the same in each translation. */
  readonly prelude = parsePython(PRELUDE + OBJECT_PRELUDE);
  /** The program has objects at all. */
  isUsed = false;
  private isComplete = true;
  /** What came up last concerns more than the function that is being translated. */
  private reachesOthers = false;
  /** The variables that hold objects, by the function they are in. */
  private readonly variables = new Map<string, Set<string>>();
  /** The parts of the text that work on objects, though they could have types, with what is against the types. */
  private readonly reasons = new Map<Node, PythonCompileError>();
  /** `Any` is any object: a value has come up that a type with some known ones cannot hold. */
  isAnyObject = false;

  /** Run `translate` until it learns nothing new. */
  settle<T>(translate: () => T): T {
    for (;;) {
      this.isComplete = true;
      this.reachesOthers = false;
      try {
        const result = translate();
        if (this.isComplete) return result;
      } catch (thrown) {
        // After something new, any other error can come from what the rest of the program does not know yet.
        if (this.isComplete) throw thrown;
      }
    }
  }

  /** Run `translate`, which translates one function, until it learns nothing new about that. */
  settleFunction<T>(translate: () => T): T {
    for (;;)
      try {
        return translate();
      } catch (thrown) {
        if (thrown !== TRANSLATE_AGAIN || this.reachesOthers) throw thrown;
      }
  }

  use(): void {
    if (this.isUsed) return;
    this.isUsed = true;
    this.isComplete = false;
  }

  /** `scope`: the function, or `MODULE` for the variables that every function sees. */
  variablesOf(scope: string): ReadonlySet<string> {
    return this.variables.get(scope) ?? new Set();
  }

  /** Whether that is new. */
  addVariable(scope: string, name: string): boolean {
    const names = this.variables.get(scope) ?? new Set();
    if (names.has(name)) return false;
    this.variables.set(scope, names.add(name));
    this.isComplete = false;
    this.reachesOthers ||= scope === MODULE;
    return true;
  }

  wantsObject(at: Node): boolean {
    return this.reasons.has(at);
  }

  /** Why the typed translation does not take `at`, as far as that is known. */
  reasonFor(at: Node): PythonCompileError | undefined {
    return this.reasons.get(at);
  }

  /** Whether that is new. */
  refuseTypes(at: Node, reason: PythonCompileError): boolean {
    if (this.reasons.has(at)) return false;
    this.reasons.set(at, reason);
    this.isComplete = false;
    return true;
  }

  /** Whether that is new. */
  makeAnyObject(): boolean {
    if (this.isAnyObject) return false;
    this.isAnyObject = true;
    this.isComplete = false;
    this.reachesOthers = true;
    return true;
  }
}
