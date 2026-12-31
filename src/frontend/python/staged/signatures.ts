// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which arguments Python's built-in functions and methods take here. What they would overlook is refused. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import type { Arguments, Value } from "./values.js";

/** A method of a value of the kind `T`. */
export type MethodOf<T> = (
  run: Evaluator,
  self: T,
  args: readonly Value[],
  at: Node,
  keywords: Arguments["keywords"],
) => Value;

export interface Signature<C> {
  /** How many arguments without a name. */
  readonly least: number;
  readonly most: number;
  /** `**`: any. */
  readonly keywords: readonly string[];
  readonly call: C;
}

/** `call` with exactly `count` arguments, or from the first to the second number of them. */
export function takes<C>(count: number | readonly [number, number], call: C, ...keywords: string[]): Signature<C> {
  const [least, most] = typeof count === "number" ? [count, count] : count;
  return { least, most, keywords, call };
}

export const accepts = (
  { least, most, keywords }: Signature<unknown>,
  { values, keywords: given }: Arguments,
): boolean =>
  values.length >= least &&
  values.length <= most &&
  (keywords.includes("**") || [...given.keys()].every((keyword) => keywords.includes(keyword)));

export function checkArguments(
  name: string,
  { least, most, keywords }: Signature<unknown>,
  given: Arguments,
  at: Node,
): void {
  const { length } = given.values;
  if (length < least || length > most) refuse(`${name}() with ${length} arguments is not supported`, at);
  for (const keyword of given.keywords.keys())
    if (!keywords.includes(keyword) && !keywords.includes("**"))
      refuse(`${name}() with '${keyword}' is not supported`, at);
}
