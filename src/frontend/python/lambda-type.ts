// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What is known about a `lambda` without its code (`lambdas.ts`). */
import type { GenericFunction } from "./generic.js";
import type { Expression } from "./syntax.js";
import type { TupleType } from "./tuples.js";
import { ReferenceType, type ValueType } from "./types.js";

/** What a call of `functools.partial` said about the calls of the function that it made (`partials.ts`). */
export interface PartialCall {
  /** The function by its name; undefined if it is the first of the held values. */
  readonly callee: Expression | undefined;
  /** How many arguments it holds without names, and the names of those behind these. */
  readonly count: number;
  readonly keywords: readonly string[];
}

/** The code that it runs and the types of the local variables that it holds. */
export class LambdaType extends ReferenceType {
  readonly irType: TupleType["irType"];

  constructor(
    readonly held: TupleType,
    readonly code: GenericFunction,
    readonly partial?: PartialCall,
  ) {
    super();
    this.irType = held.irType;
  }

  override get key(): string {
    const { module, definition } = this.code;
    return `${module.name}.${definition.name}[${this.held.key}]`;
  }

  override toString(): string {
    return `the ${this.partial ? "partial" : "lambda"} of line ${this.code.definition.position.line}`;
  }
}

export const isLambda = (type: ValueType): type is LambdaType => type instanceof LambdaType;

/** The lambdas that nothing runs after the expression around them. */
const usedNow = new WeakSet<Expression>();
export const isUsedNow = (lambda: Expression): boolean => usedNow.has(lambda);

/** Note that `value`, if it is a lambda, runs only before the expression around it has its value. */
export function noteUsedNow(value: Expression | undefined): void {
  if (value?.kind === "lambda") usedNow.add(value);
}
