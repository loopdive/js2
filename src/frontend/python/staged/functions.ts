// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How the arguments of a call reach the parameters. */
import type { Node } from "../syntax.js";
import { dictOf } from "./dicts.js";
import { raise } from "./errors.js";
import { type Arguments, Cells, type FunctionObject, tuple } from "./values.js";

export function bindArguments(
  { qualifiedName: name, parameters, defaults }: FunctionObject,
  args: Arguments,
  at: Node,
): Cells {
  const cells: Cells = new Cells();
  const keywords = new Map(args.keywords);
  let next = 0;
  const missing: string[] = [];
  const missingByName: string[] = [];
  for (const { name: parameter, rest, isKeywordOnly } of parameters) {
    if (rest === "*") {
      cells.set(parameter, tuple(args.values.slice(next)));
      next = args.values.length;
    } else if (rest === "**") {
      cells.set(parameter, dictOf(keywords));
      keywords.clear();
    } else {
      const given = !isKeywordOnly && next < args.values.length ? args.values[next++] : keywords.get(parameter);
      if (given && given !== keywords.get(parameter) && keywords.has(parameter))
        raise("TypeError", `${name}() got multiple values for argument '${parameter}'`, at);
      keywords.delete(parameter);
      const value = given ?? defaults.get(parameter);
      if (value) cells.set(parameter, value);
      else (isKeywordOnly ? missingByName : missing).push(`'${parameter}'`);
    }
  }
  const [unknown] = keywords.keys();
  if (unknown !== undefined) raise("TypeError", `${name}() got an unexpected keyword argument '${unknown}'`, at);
  if (next < args.values.length) {
    const positional = parameters.filter(({ rest, isKeywordOnly }) => !rest && !isKeywordOnly);
    const optional = positional.filter((parameter) => defaults.has(parameter.name)).length;
    raise(
      "TypeError",
      `${name}() takes ${accepted(positional.length, optional)} but ${args.values.length} ${args.values.length === 1 ? "was" : "were"} given`,
      at,
    );
  }
  for (const [names, kind] of [
    [missing, "positional"],
    [missingByName, "keyword-only"],
  ] as const)
    if (names.length)
      raise(
        "TypeError",
        `${name}() missing ${names.length} required ${kind} ${names.length === 1 ? "argument" : "arguments"}: ${listed(names)}`,
        at,
      );
  return cells;
}

const accepted = (count: number, optional: number): string =>
  optional
    ? `from ${count - optional} to ${count} positional arguments`
    : `${count} positional ${count === 1 ? "argument" : "arguments"}`;

/** `a`, `a and b`, `a, b, and c` */
const listed = (names: readonly string[]): string =>
  names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
