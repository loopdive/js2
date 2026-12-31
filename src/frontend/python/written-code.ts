// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python code that stands for a decorator or a base class of the library, as a program could write it itself. */
import { parsePython } from "./parser.js";
import type { Expression, Node, Statement } from "./syntax.js";

/** The statements of `code` at the place `position` of the program, with `names` in place of its own. */
export const codeAt = (
  code: string,
  position: Node["position"],
  names: ReadonlyMap<string, string>,
): readonly Statement[] => parsePython(code).map((statement) => placedAt(statement, position, names) as Statement);

function placedAt(part: unknown, position: Node["position"], names: ReadonlyMap<string, string>): unknown {
  if (typeof part === "string") return names.get(part) ?? part;
  if (Array.isArray(part)) return part.map((each) => placedAt(each, position, names));
  if (typeof part !== "object" || part === null) return part;
  return Object.fromEntries(
    Object.entries(part).map(([key, value]) => [key, key === "position" ? position : placedAt(value, position, names)]),
  );
}

/** What `statements` call the parts of the library's `module`, `name` or `module.name`, and what these are there. */
export function importedFrom(
  statements: readonly Statement[],
  module: string,
  offered: readonly string[],
): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const statement of statements)
    if (statement.kind === "from" && statement.module === module)
      for (const { name, local } of statement.names) found.set(local, name);
    else if (statement.kind === "import" && statement.module === module)
      for (const name of offered) found.set(`${statement.local ?? statement.module}.${name}`, name);
  return found;
}

/** `name` or `module.name` as the program writes it; empty for any other expression. */
export function writtenName(expression: Expression): string {
  if (expression.kind === "name") return expression.name;
  const isDotted = expression.kind === "attribute" && expression.object.kind === "name";
  return isDotted ? `${(expression.object as { name: string }).name}.${expression.name}` : "";
}
