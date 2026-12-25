// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names that statements assign, by the text alone: once for each place that does. */
import type { Statement } from "./syntax.js";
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
