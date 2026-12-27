// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program needs CPython's objects for, as far as its translation has found that out. A list of numbers can turn
 * out to hold a text far behind the place that made it, so a program is translated again until nothing new comes up.
 */
import { parsePython } from "../parser.js";
import { PRELUDE } from "../prelude.js";
import type { Expression } from "../syntax.js";
import { OBJECT_PRELUDE } from "./prelude.js";

/** Thrown where what was found out makes the rest of the translation useless. */
export const TRANSLATE_AGAIN: unique symbol = Symbol("translate again");

export class ObjectKnowledge {
  /** The support code, whose expressions are the same in each translation. */
  readonly prelude = parsePython(PRELUDE + OBJECT_PRELUDE);
  /** The program has objects at all. */
  isUsed = false;
  private isComplete = true;
  /** The variables that hold objects, by the function they are in. */
  private readonly variables = new Map<string, Set<string>>();
  /** The expressions whose value has to be an object, though they could have a type. */
  private readonly expressions = new Set<Expression>();

  /** Run `translate` until it learns nothing new. */
  settle<T>(translate: () => T): T {
    for (;;) {
      this.isComplete = true;
      try {
        const result = translate();
        if (this.isComplete) return result;
      } catch (thrown) {
        if (thrown !== TRANSLATE_AGAIN) throw thrown;
      }
    }
  }

  use(): void {
    if (this.isUsed) return;
    this.isUsed = true;
    this.isComplete = false;
  }

  variablesOf(scope: string): ReadonlySet<string> {
    return this.variables.get(scope) ?? new Set();
  }

  /** Whether that is new. */
  addVariable(scope: string, name: string): boolean {
    const names = this.variables.get(scope) ?? new Set();
    if (names.has(name)) return false;
    this.variables.set(scope, names.add(name));
    this.isComplete = false;
    return true;
  }

  wantsObject(expression: Expression): boolean {
    return this.expressions.has(expression);
  }

  /** Whether that is new. */
  addExpression(expression: Expression): boolean {
    if (this.expressions.has(expression)) return false;
    this.expressions.add(expression);
    this.isComplete = false;
    return true;
  }
}
