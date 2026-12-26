// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Where the unknown types of a file come from. One unknown value makes all that is computed from it unknown, so
// the few places that it starts from are what is worth changing.
import type { CheckedPlace, TypeCheck, Unknown } from "./check-types.js";

export interface UnknownCause extends Unknown {
  /** How many names, results and expressions are unknown because of it: a value with several causes counts for one. */
  readonly names: number;
  readonly expressions: number;
}

/** The one with the most unknown expressions first. */
export function unknownCauses({ places }: TypeCheck): UnknownCause[] {
  const causes = new Map<string, Unknown & { names: number; expressions: number }>();
  for (const { kind, state, unknown } of places) {
    if (!unknown || state === "guessed") continue;
    const key = causeKey(unknown);
    if (!causes.has(key)) causes.set(key, { ...unknown, names: 0, expressions: 0 });
    causes.get(key)![kind === "expression" ? "expressions" : "names"]++;
  }
  return [...causes.values()].sort((a, b) => b.expressions - a.expressions || b.names - a.names);
}

export const causeKey = ({ reason, from }: Unknown): string => `${from ? `${from.file} ${from.start}` : ""} ${reason}`;

/** What the guesses of a check rest on. */
export function guessRestsOn({ declarations }: TypeCheck): string {
  const use = "holds for as long as values from outside are what the code seems to expect";
  return declarations.length > 0 ? `${use} and ${declarations.join(", ")} is right` : use;
}

/** Names and results, where a type can be told once for all uses. */
export const isDeclared = ({ kind }: CheckedPlace): boolean => kind !== "expression";
