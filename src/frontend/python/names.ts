// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names in code, by the text alone: which ones it assigns, once for each place that does, and which it uses. */
import type { Annotation, Expression, ExpressionOf, Statement, StatementOf } from "./syntax.js";

/** Use the lexical class spelling for both attribute tokens and slot declarations. */
export function privateName(className: string | undefined, name: string): string {
  if (!className || !name.startsWith("__") || name.endsWith("__") || name.includes(".")) return name;
  const owner = className.replace(/^_+/, "");
  return owner ? `_${owner}${name}` : name;
}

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
    else if (statement.kind === "match") for (const arm of statement.cases) locals.push(...arm.names);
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
    if (statement.kind === "match") for (const arm of statement.cases) eachStatement(arm.body, visit);
    else if (statement.kind === "if") eachStatement(statement.then, visit);
    else if (
      statement.kind === "for" ||
      statement.kind === "while" ||
      statement.kind === "with" ||
      statement.kind === "block"
    )
      eachStatement(statement.body, visit);
    else if (statement.kind === "try") {
      eachStatement(statement.body, visit);
      for (const handler of statement.handlers) eachStatement(handler.body, visit);
    }
    if ("otherwise" in statement) eachStatement(statement.otherwise, visit);
    if (statement.kind === "try") eachStatement(statement.last, visit);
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

/** Whether the code declares a type anywhere. The parser gives a type to `self`, at the place of the name itself. */
export function hasAnnotation(code: unknown): boolean {
  if (typeof code !== "object" || code === null) return false;
  const { annotation, returns, position } = code as {
    annotation?: Annotation;
    returns?: Annotation;
    position?: unknown;
  };
  const isWritten = !!annotation && annotation.position !== position;
  return isWritten || !!returns || Object.values(code).some(hasAnnotation);
}

/** Whether a function with this body can return more than None. */
export function returnsValue(body: readonly Statement[]): boolean {
  let found = false;
  eachStatement(body, (statement) => {
    found ||= statement.kind === "return" && statement.value !== undefined && statement.value.kind !== "none";
  });
  return found;
}

/** The names that an assignment to `target` binds. */
export function namesIn(target: Expression): readonly string[] {
  if (target.kind === "name") return [target.name];
  if (target.kind === "starred") return namesIn(target.value);
  return target.kind === "tuple" || target.kind === "list" ? target.elements.flatMap(namesIn) : [];
}

/** All names that `statements` make local to the function they are the body of. */
export function localNames(statements: readonly Statement[]): ReadonlySet<string> {
  const outer: string[] = [];
  const locals: string[] = [];
  const bind = (target: Expression | undefined): void => {
    if (target) locals.push(...namesIn(target));
  };
  eachStatement(statements, (statement) => {
    if ("target" in statement) bind(statement.target);
    switch (statement.kind) {
      case "match":
        for (const arm of statement.cases) locals.push(...arm.names);
        return;
      case "global":
      case "nonlocal":
        outer.push(...statement.names);
        return;
      case "function":
      case "class":
      case "typeAlias":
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
  locals.push(...expressionsIn(statements, "named").map(({ target }) => target.name));
  return new Set(locals.filter((name) => !outer.includes(name)));
}

/** What a function anywhere in `part` declares as `global` or `nonlocal`. */
export function declaredNames(part: unknown): readonly string[] {
  if (typeof part !== "object" || part === null) return [];
  const { kind } = part as Statement;
  if (kind === "global" || kind === "nonlocal") return (part as StatementOf<typeof kind>).names;
  return Object.values(part).flatMap(declaredNames);
}

/** Whether `name` stands anywhere in `part` but in `without`, also where a statement or a `lambda` gives it a value. */
export function mentions(part: unknown, name: string, without?: ReadonlySet<unknown>): boolean {
  if (typeof part !== "object" || part === null) return part === name;
  if (without?.has(part)) return false;
  const { kind, object, ...inside } = part as { readonly kind?: string; readonly object?: unknown };
  if (kind === "str") return false;
  if (mentions(object, name, without)) return true;
  return kind !== "attribute" && Object.values(inside).some((each) => mentions(each, name, without));
}

/** `part` with what `change` makes of each object in it, whose own parts are changed already. One object stays one. */
export function changedParts<T>(part: T, change: (part: object) => object): T {
  const known = new Map<object, object>();
  const changed = (each: unknown): unknown => {
    if (typeof each !== "object" || each === null) return each;
    const found = known.get(each) ?? change(withParts(each, changed));
    known.set(each, found);
    return found;
  };
  return changed(part) as T;
}

const withParts = (part: object, change: (part: unknown) => unknown): object =>
  Array.isArray(part)
    ? part.map(change)
    : Object.fromEntries(Object.entries(part).map(([key, value]) => [key, change(value)]));

/** `part` with other names for the variables in `names`; those of `lambda` parameters and behind `as` stay. */
export function renamed<T>(part: T, names: ReadonlyMap<string, string>): T {
  if (typeof part !== "object" || part === null) return part;
  const node = part as T & Expression;
  if (node.kind === "name") return { ...node, name: names.get(node.name) ?? node.name };
  return withParts(part, (each) => renamed(each, names)) as T;
}

/** The names that comprehensions and lambdas in `part` bind for themselves. */
export function innerNames(part: unknown): readonly string[] {
  if (typeof part !== "object" || part === null) return [];
  const node = part as Expression;
  const own: string[] = [];
  if (node.kind === "lambda") own.push(...node.parameters.map(({ name }) => name));
  if (node.kind === "comprehension") own.push(...node.clauses.flatMap(({ target }) => namesIn(target)));
  return [...own, ...Object.values(part).flatMap(innerNames)];
}
