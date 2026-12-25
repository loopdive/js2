// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names that statements assign, by the text alone: once for each place that does. */
import type { Expression, Statement } from "./syntax.js";
import { nameOf } from "./typed-subset.js";

export interface AssignedNames {
  /** Those of `global` statements. */
  readonly globals: readonly string[];
  readonly locals: readonly string[];
}

export function assignedNames(statements: readonly Statement[]): AssignedNames {
  const globals: string[] = [];
  const locals: string[] = [];
  const visit = (statement: Statement): void => {
    switch (statement.kind) {
      case "global":
        globals.push(...statement.names);
        return;
      case "assign":
      case "augmented":
        if (statement.target.kind === "name") locals.push(statement.target.name);
        return;
      case "if":
        statement.then.forEach(visit);
        statement.otherwise.forEach(visit);
        return;
      case "for":
        locals.push(nameOf(statement.target));
        statement.body.forEach(visit);
        return;
      case "while":
        statement.body.forEach(visit);
    }
  };
  statements.forEach(visit);
  return { globals, locals };
}

/** All names that `statements` make local to the function they are the body of. */
export function localNames(statements: readonly Statement[]): ReadonlySet<string> {
  const globals: string[] = [];
  const locals: string[] = [];
  const bind = (target: Expression | undefined): void => {
    if (target?.kind === "name") locals.push(target.name);
    else if (target?.kind === "starred") bind(target.value);
    else if (target?.kind === "tuple" || target?.kind === "list") target.elements.forEach(bind);
  };
  const visit = (statement: Statement): void => {
    if ("target" in statement) bind(statement.target);
    if ("body" in statement && statement.kind !== "function" && statement.kind !== "class")
      statement.body.forEach(visit);
    switch (statement.kind) {
      case "global":
        globals.push(...statement.names);
        return;
      case "function":
      case "class":
        locals.push(statement.name);
        return;
      case "from":
        locals.push(...statement.names.map(({ local }) => local));
        return;
      case "import":
        locals.push(statement.local ?? statement.module.split(".")[0]!);
        return;
      case "assign":
        statement.also?.forEach(bind);
        return;
      case "if":
        [...statement.then, ...statement.otherwise].forEach(visit);
        return;
      case "with":
        statement.items.forEach(({ target }) => bind(target));
        return;
      case "delete":
        statement.targets.forEach(bind);
    }
  };
  statements.forEach(visit);
  return new Set(locals.filter((name) => !globals.includes(name)));
}
