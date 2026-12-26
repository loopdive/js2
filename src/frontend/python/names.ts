// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names that statements assign, by the text alone: once for each place that does. */
import type { Expression, ExpressionOf, Statement } from "./syntax.js";
import { nameOf } from "./typed-subset.js";

export interface AssignedNames {
  /** Those of `global` statements. */
  readonly globals: readonly string[];
  readonly locals: readonly string[];
}

export function assignedNames(statements: readonly Statement[]): AssignedNames {
  const globals: string[] = [];
  const locals: string[] = [];
  eachStatement(statements, (statement) => {
    if (statement.kind === "global") globals.push(...statement.names);
    else if (statement.kind === "for") locals.push(nameOf(statement.target));
    else if ((statement.kind === "assign" || statement.kind === "augmented") && statement.target.kind === "name")
      locals.push(statement.target.name);
  });
  return { globals, locals };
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

/** The expressions of one kind in the code of a function, without those in functions, lambdas and classes in it. */
export function expressionsIn<K extends Expression["kind"]>(code: unknown, kind: K): readonly ExpressionOf<K>[] {
  if (typeof code !== "object" || code === null) return [];
  if (Array.isArray(code)) return code.flatMap((each) => expressionsIn(each, kind));
  const node = code as Expression | Statement;
  if (node.kind === "function" || node.kind === "class" || node.kind === "lambda") return [];
  const inside = Object.values(node).flatMap((each) => expressionsIn(each, kind));
  return node.kind === kind ? [node as ExpressionOf<K>, ...inside] : inside;
}

/** All names that `statements` make local to the function they are the body of. */
export function localNames(statements: readonly Statement[]): ReadonlySet<string> {
  const outer: string[] = [];
  const locals: string[] = [];
  const bind = (target: Expression | undefined): void => {
    if (target?.kind === "name") locals.push(target.name);
    else if (target?.kind === "starred") bind(target.value);
    else if (target?.kind === "tuple" || target?.kind === "list") target.elements.forEach(bind);
  };
  eachStatement(statements, (statement) => {
    if ("target" in statement) bind(statement.target);
    switch (statement.kind) {
      case "global":
      case "nonlocal":
        outer.push(...statement.names);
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
      case "with":
        statement.items.forEach(({ target }) => bind(target));
        return;
      case "try":
        locals.push(...statement.handlers.flatMap(({ name }) => name ?? []));
        return;
      case "delete":
        statement.targets.forEach(bind);
    }
  });
  locals.push(...expressionsIn(statements, "named").map(({ target }) => target.name));
  return new Set(locals.filter((name) => !outer.includes(name)));
}
