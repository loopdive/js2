// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names that statements assign, by the text alone: once for each place that does. */
import type { Expression, Statement, StatementOf } from "./syntax.js";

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
    else if (statement.kind === "for") locals.push(...namesIn(statement.target));
    else if (statement.kind === "try") locals.push(...handledNames(statement));
    else if (statement.kind === "assign")
      locals.push(...[statement.target, ...(statement.also ?? [])].flatMap(namesIn));
    else if (statement.kind === "augmented") locals.push(...namesIn(statement.target));
  });
  return { globals, locals };
}

/** Visit all statements of a function or module, also those in others, but not the code of definitions in it. */
export function eachStatement(statements: readonly Statement[], visit: (statement: Statement) => void): void {
  for (const statement of statements) {
    visit(statement);
    if (statement.kind === "if") eachStatement([...statement.then, ...statement.otherwise], visit);
    else if (statement.kind === "try") {
      const { body, handlers, otherwise, cleanup = [] } = statement;
      eachStatement([...body, ...handlers.flatMap((handler) => handler.body), ...otherwise, ...cleanup], visit);
    } else if (statement.kind === "for" || statement.kind === "while" || statement.kind === "with")
      eachStatement(statement.body, visit);
  }
}

/** The names that `statements` give a value more than once, by several of them or in a loop, or take it away from. */
export function changingNames(statements: readonly Statement[]): ReadonlySet<string> {
  const inLoops: Statement[] = [];
  eachStatement(statements, (statement) => {
    if (statement.kind === "for" || statement.kind === "while") inLoops.push(statement);
  });
  const { locals } = assignedNames(statements);
  const again = locals.filter((name, index) => locals.indexOf(name) < index);
  return new Set([...assignedNames(inLoops).locals, ...again, ...deletedNames(statements)]);
}

/** The names that code loses: Python deletes what stands behind `as` at the end of the handler. */
export function deletedNames(statements: readonly Statement[]): ReadonlySet<string> {
  const names: string[] = [];
  eachStatement(statements, (statement) => {
    if (statement.kind === "try") names.push(...handledNames(statement));
  });
  return new Set(names);
}

/** The names behind `as` of a `try`. */
const handledNames = ({ handlers }: StatementOf<"try">): readonly string[] =>
  handlers.flatMap(({ name }) => name ?? []);

/** Whether there is a `try` in `statements` or in a definition there. */
export function hasTry(statements: readonly Statement[]): boolean {
  let found = false;
  eachStatement(statements, (statement) => {
    found ||= statement.kind === "try";
    if (statement.kind === "function" || statement.kind === "class") found ||= hasTry(statement.body ?? []);
  });
  return found;
}

/** What the statements `name = value` assign; undefined if other statements assign `name` too. */
export function valuesOf(statements: readonly Statement[], name: string): readonly Expression[] | undefined {
  const values: Expression[] = [];
  eachStatement(statements, (statement) => {
    if (statement.kind === "assign" && !statement.also && namesIn(statement.target).includes(name))
      if (statement.target.kind === "name") values.push(statement.value);
  });
  return assignedNames(statements).locals.filter((each) => each === name).length === values.length ? values : undefined;
}

/** Whether the code can raise `StopIteration`, which a generator takes. */
export function raisesStop(code: unknown): boolean {
  if (typeof code !== "object" || code === null) return false;
  const { kind, name, callee } = code as { kind?: unknown; name?: unknown; callee?: Expression };
  if (kind === "name" && name === "StopIteration") return true;
  if (kind === "call" && callee!.kind === "name" && callee!.name === "next") return true;
  return Object.values(code).some(raisesStop);
}

/** The names that an assignment to `target` binds. */
export function namesIn(target: Expression): readonly string[] {
  if (target.kind === "name") return [target.name];
  if (target.kind === "starred") return namesIn(target.value);
  return target.kind === "tuple" || target.kind === "list" ? target.elements.flatMap(namesIn) : [];
}

/** All names that `statements` make local to the function they are the body of. */
export function localNames(statements: readonly Statement[]): ReadonlySet<string> {
  const globals: string[] = [];
  const locals: string[] = [];
  const bind = (target: Expression | undefined): void => {
    if (target) locals.push(...namesIn(target));
  };
  eachStatement(statements, (statement) => {
    if ("target" in statement) bind(statement.target);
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
      case "try":
        locals.push(...handledNames(statement));
        return;
      case "with":
        statement.items.forEach(({ target }) => bind(target));
        return;
      case "delete":
        statement.targets.forEach(bind);
    }
  });
  return new Set(locals.filter((name) => !globals.includes(name)));
}
