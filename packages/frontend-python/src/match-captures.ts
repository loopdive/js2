// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names that the cases of `match` capture, which can have another type in each case. */
import { changedParts, mentions, renamed } from "./names.js";
import type { FunctionDefinition, MatchCase, Pattern, Statement, StatementOf } from "./syntax.js";

export const isMatch = (part: unknown): part is StatementOf<"match"> =>
  typeof part === "object" && part !== null && (part as Statement).kind === "match";

/** The cases of each `match` in `part`. */
export function casesIn(part: unknown): readonly MatchCase[] {
  if (typeof part !== "object" || part === null) return [];
  return [...(isMatch(part) ? part.cases : []), ...Object.values(part).flatMap(casesIn)];
}

/** `statements`, where a name that only cases use that capture it is another variable in each. */
export const withOwnCaptures = (statements: readonly Statement[]): readonly Statement[] =>
  ownCaptures(
    changedParts(statements, (part) => ((part as FunctionDefinition).kind === "function" ? ownCaptures(part) : part)),
  );

/** The same for the names of one function or module. */
function ownCaptures<T extends object>(scope: T): T {
  const cases = casesIn(scope);
  const names = new Map<string, Map<string, string>>();
  const placeOf = ({ position: { line, column } }: MatchCase): string => `${line}:${column}`;
  for (const name of new Set(cases.flatMap((each) => each.names))) {
    const capturing = new Set<unknown>(cases.filter((each) => each.names.includes(name)));
    const isNested = cases.some((each) => capturing.has(each) && casesIn(each.body).some((one) => capturing.has(one)));
    if (capturing.size < 2 || isNested || mentions(scope, name, capturing)) continue;
    for (const each of cases.filter((one) => capturing.has(one))) {
      const place = placeOf(each);
      names.set(place, (names.get(place) ?? new Map<string, string>()).set(name, `${name} of the case ${place}`));
    }
  }
  if (!names.size) return scope;
  return changedParts(scope, (part) => {
    const own = "pattern" in part && "guard" in part ? names.get(placeOf(part as MatchCase)) : undefined;
    return own ? renamedCase(part as MatchCase, own) : part;
  });
}

function renamedCase(given: MatchCase, names: ReadonlyMap<string, string>): MatchCase {
  const body = renamed(given.body, names);
  const guard = renamed(given.guard, names);
  // A `lambda` or an `except` has the name for itself.
  if ([...names.keys()].some((name) => mentions([body, guard], name))) return given;
  const pattern = changedParts(given.pattern, (part) => {
    const { form, name, rest } = part as { form?: Pattern["form"]; name?: string; rest?: string };
    if (form === "capture" || form === "as") return { ...part, name: names.get(name!) ?? name };
    return form === "mapping" && rest ? { ...part, rest: names.get(rest) ?? rest } : part;
  });
  return { ...given, body, guard, pattern };
}
