// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names that statements bind, by the text alone. */
import type { Expression, Statement } from "./syntax.js";

export interface BoundNames {
  /** Those of `global` statements. */
  readonly globals: readonly string[];
  /** Once for each place that binds the variable. */
  readonly variables: readonly string[];
  /** Those of functions, classes, imports and caught exceptions. */
  readonly definitions: readonly string[];
}

export function boundNames(statements: readonly Statement[]): BoundNames {
  const globals: string[] = [];
  const variables: string[] = [];
  const definitions: string[] = [];
  const bind = (target: Expression | undefined): void => {
    if (target?.kind === "name") variables.push(target.name);
    else if (target?.kind === "starred") bind(target.value);
    else if (target?.kind === "tuple" || target?.kind === "list") target.elements.forEach(bind);
  };
  eachStatement(statements, (statement) => {
    if ("target" in statement) bind(statement.target);
    switch (statement.kind) {
      case "global":
        globals.push(...statement.names);
        return;
      case "function":
      case "class":
        definitions.push(statement.name);
        return;
      case "from":
        definitions.push(...statement.names.map(({ local }) => local));
        return;
      case "import":
        definitions.push(statement.local ?? statement.module.split(".")[0]!);
        return;
      case "assign":
        statement.also?.forEach(bind);
        return;
      case "with":
        statement.items.forEach(({ target }) => bind(target));
        return;
      case "try":
        definitions.push(...statement.handlers.flatMap(({ name }) => name ?? []));
        return;
      case "delete":
        statement.targets.forEach(bind);
    }
  });
  return { globals, variables, definitions };
}

/** All names that `statements` make local to the function they are the body of. */
export function localNames(statements: readonly Statement[]): ReadonlySet<string> {
  const { globals, variables, definitions } = boundNames(statements);
  return new Set([...variables, ...definitions].filter((name) => !globals.includes(name)));
}

/** Whether a function with this body can return more than None. */
export function returnsValue(body: readonly Statement[]): boolean {
  let found = false;
  eachStatement(body, (statement) => {
    found ||= statement.kind === "return" && statement.value !== undefined && statement.value.kind !== "none";
  });
  return found;
}

/** Visit all statements of a function or module, also those in others, but not the code of definitions in it. */
function eachStatement(statements: readonly Statement[], visit: (statement: Statement) => void): void {
  for (const statement of statements) {
    visit(statement);
    if (statement.kind === "if") eachStatement([...statement.then, ...statement.otherwise], visit);
    else if (statement.kind === "for" || statement.kind === "while" || statement.kind === "with")
      eachStatement(statement.body, visit);
    else if (statement.kind === "try") {
      const { body, handlers, otherwise, last } = statement;
      for (const part of [body, ...handlers.map((handler) => handler.body), otherwise, last])
        eachStatement(part, visit);
    }
  }
}
