// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's statements as IR. */
import type { IrInstr, IrValueId } from "../../ir/core/nodes.js";
import { requireBound, requireMembers, requireSignature } from "./annotations.js";
import { meet, type PythonBody, type PythonValue } from "./body.js";
import { LIBRARY } from "./builtins.js";
import { methodName } from "./classes.js";
import { refuse } from "./diagnostics.js";
import { decided } from "./generic.js";
import { guarded } from "./handlers.js";
import { iteratorOf, lowerIterable } from "./iteration.js";
import { advance, current } from "./iterators.js";
import { forEach, whileLoop } from "./loops.js";
import { lowerAs, lowerCall, lowerCondition, lowerExpression, operated } from "./lower-expression.js";
import { raise } from "./raising.js";
import type { ClassDefinition, Expression, ExpressionOf, Node, Statement, StatementOf } from "./syntax.js";
import { isForeignField, isPattern, store, targetOf, targetType } from "./targets.js";
import { isList } from "./types.js";

const NESTED_IMPORT = "an import inside of another statement is not supported";

/** `nested`: the statement stands inside another one, and what it assigns may not reach what follows. */
type Lower<K extends Statement["kind"]> = (body: PythonBody, statement: StatementOf<K>, nested: boolean) => void;

const unsupported =
  (what: string) =>
  (_: PythonBody, at: Node): never =>
    refuse(`${what} is not supported`, at);

const LOWER: { readonly [K in Statement["kind"]]: Lower<K> } = {
  assert: unsupported("'assert'"),
  with: unsupported("'with'"),
  delete: unsupported("'del'"),
  declaration: unsupported("a declaration without a value"),
  function: (body, at, nested) => {
    if (body.owner || nested) refuse("a function inside of another statement is not supported", at);
    requireSignature(body, at);
    body.bind(at.name);
  },
  class: (body, at, nested) => {
    if (body.owner || nested) refuse("a class inside of another statement is not supported", at);
    requireMembers(body, at);
    bindClass(body, at);
  },
  from: (body, at, nested) => {
    if (body.owner || nested) refuse(NESTED_IMPORT, at);
    for (const { local } of at.names) {
      const definition = body.module.definition(local);
      if (definition?.kind === "class") bindClass(body, definition);
      else body.bind(local);
    }
  },
  import: (body, at, nested) => {
    if (body.owner || nested) refuse(NESTED_IMPORT, at);
    if (!Object.hasOwn(LIBRARY, at.module) && !body.module.library(at.module))
      refuse(`the module '${at.module}' is not supported`, at);
    if (at.local) refuse("'as' behind the name of a module is not supported", at);
    body.bind(at.module);
  },
  global: (body, at) => {
    if (!body.owner) refuse("'global' outside of a function has no effect and is not supported", at);
  },
  pass: () => {},
  future: () => {},
  expression: (body, { value }) => {
    if (value.kind === "call") lowerCall(body, value);
    else lowerExpression(body, value);
  },
  assign: (body, { target, annotation, value, also }, nested) => {
    if (also) refuse("an assignment to several targets is not supported", target);
    if (isPattern(target)) {
      assignEach(body, target, value, !nested);
      return;
    }
    const lowered = annotation
      ? lowerAs(body, value, body.typeNamed(annotation), "the value", isForeignField(body, target))
      : valueFor(body, target, value);
    targetOf(body, target, !nested).write(lowered);
    // In a function Python does not evaluate it.
    if (annotation && !body.owner) requireBound(body, annotation);
  },
  augmented: (body, { target, operator, value }) => {
    const written = targetOf(body, target, false);
    const old = written.read();
    if (isList(old.type)) refuse(`'${operator}=' on a list, which changes it in place, is not supported`, target);
    written.write(operated(body, operator, old, lowerExpression(body, value), target));
  },
  if: (body, statement, nested) => {
    const { condition, then, otherwise } = statement;
    const known = decided(body, condition);
    if (known !== undefined) {
      lowerStatements(body, known ? then : otherwise, nested);
      return;
    }
    const cond = conditionOf(body, statement, then);
    const before = body.bound;
    const thenCode = lowerBlock(body, then);
    const afterThen = body.bound;
    body.bound = before;
    const elseCode = lowerBlock(body, otherwise);
    body.bound = meet(afterThen, body.bound);
    body.builder.emitIfStmt({ cond, then: thenCode, else: elseCode });
  },
  while: (body, statement) => {
    const { condition, body: statements } = statement;
    whileLoop(
      body,
      () => conditionOf(body, statement, statements),
      () => lowerStatements(body, statements, true),
      condition.kind === "bool" && condition.value,
    );
  },
  for: (body, { target, iterable, body: statements }) => {
    const { suspension } = body;
    if (!suspension?.isIn(statements)) {
      forEach(body, iterable, (value) => {
        store(body, target, value, true);
        lowerStatements(body, statements, true);
      });
      return;
    }
    // The iterator has to be there still when the code comes back.
    const iterator = suspension.held(() => iteratorOf(body, lowerIterable(body, iterable), iterable));
    whileLoop(
      body,
      () => suspension.condition(statements, () => advance(body, iterator()).id),
      () => {
        suspension.unlessReturning(() => store(body, target, current(body, iterator()), false));
        lowerStatements(body, statements, true);
      },
    );
  },
  return: (body, at) => {
    if (body.suspension) {
      if (at.value && at.value.kind !== "none") lowerExpression(body, at.value);
      body.suspension.end();
      return;
    }
    const { returns, owner, builder, inferred } = body;
    if (!owner) return refuse("'return' outside of a function", at);
    if (inferred) {
      inferred.add(at.value && at.value.kind !== "none" ? lowerExpression(body, at.value).type : "None", at);
      builder.emitEarlyReturn(null);
    } else if (returns !== "None") {
      const value = at.value ?? { kind: "none", position: at.position };
      builder.emitEarlyReturn(lowerAs(body, value, returns, "the returned value").id);
    } else if (at.value && at.value.kind !== "none")
      refuse(`${owner.name}() has to declare the type of what it returns: def f() -> int`, at);
    else {
      body.initialization?.share(body.bound, at);
      builder.emitEarlyReturn(null);
    }
    body.bound = undefined;
  },
  raise: (body, statement) => raise(body, statement),
  try: (body, statement) => guarded(body, statement, (nested) => lowerStatements(body, nested, true)),
  break: (body, at) => {
    const innermost = body.loops.at(-1) ?? refuse("'break' outside loop", at);
    innermost.breaks.push(body.bound);
    body.builder.emitBrLabel(innermost.label, "break");
    body.bound = undefined;
  },
  continue: (body, at) => {
    const innermost = body.loops.at(-1) ?? refuse("'continue' not properly in loop", at);
    body.builder.emitBrLabel(innermost.label, "continue");
    body.bound = undefined;
  },
};

/** `a, b = value`: all values first, then the targets from left to right. */
function assignEach(
  body: PythonBody,
  { elements, position }: ExpressionOf<"tuple" | "list">,
  value: Expression,
  once: boolean,
): void {
  // Two literals of the same length need no tuple between them.
  if (value.kind === "tuple" && value.elements.length === elements.length) {
    const values = value.elements.map((each, index) => valueFor(body, elements[index]!, each));
    elements.forEach((each, index) => store(body, each, values[index]!, once));
  } else store(body, { kind: "tuple", elements, position }, lowerExpression(body, value), once);
}

/** The value of `value`, which is assigned to `target`. */
function valueFor(body: PythonBody, target: Expression, value: Expression): PythonValue {
  const known = targetType(body, target);
  return known ? lowerAs(body, value, known, "the value", isForeignField(body, target)) : lowerExpression(body, value);
}

function bindClass(body: PythonBody, { name, methods }: ClassDefinition): void {
  for (const method of methods) body.bind(methodName(name, method.name));
  body.bind(name);
}

/** The condition of `statement`, which runs `inside` if it is true. */
function conditionOf(
  body: PythonBody,
  statement: StatementOf<"if" | "while">,
  inside: readonly Statement[],
): IrValueId {
  const lower = (): IrValueId => lowerCondition(body, statement.condition);
  return body.suspension?.isIn([statement]) ? body.suspension.condition(inside, lower) : lower();
}

/** Translate `statements` up to the first that control does not get to. */
export function lowerStatements(body: PythonBody, statements: readonly Statement[], nested: boolean): void {
  const lower = (statement: Statement): void =>
    (LOWER[statement.kind] as Lower<Statement["kind"]>)(body, statement, nested);
  if (body.suspension?.isIn(statements)) body.suspension.lower(statements, lower);
  else for (const statement of statements) if (body.bound) lower(statement);
}

const lowerBlock = (body: PythonBody, statements: readonly Statement[]): IrInstr[] =>
  body.builder.collectBodyInstrs(() => lowerStatements(body, statements, true));
