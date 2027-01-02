// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's statements as IR. */
import type { IrInstr, IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { requireBound, requireMembers, requireSignature } from "./annotations.js";
import { askAny, hasAny, runAny } from "./any.js";
import type { Block, PythonBody, PythonValue } from "./body.js";
import { meet } from "./known.js";
import { methodName } from "./classes.js";
import { derived } from "./derived.js";
import { PythonCompileError, refuse } from "./diagnostics.js";
import { constantOf, decided } from "./generic.js";
import { guarded } from "./handlers.js";
import { isOwnCode } from "./library.js";
import { TYPING } from "./typing-names.js";
import { iteratorOf, lowerIterable } from "./iteration.js";
import { advance, current } from "./iterators.js";
import { forEach, whileLoop } from "./loops.js";
import { lowerAs, lowerCall, lowerCondition, lowerExpression, lowerPart, operated } from "./lower-expression.js";
import { assignedNames } from "./names.js";
import { factsWhere } from "./narrowing.js";
import { boxed } from "./objects/conversions.js";
import { callWithObjects } from "./objects/expressions.js";
import { typedOr } from "./objects/fallback.js";
import { arithmetic, deleteItem } from "./objects/operations.js";
import { nothing, nothingOf, type OptionalType, withoutNothing } from "./optionals.js";
import { isCollection, placeIn } from "./collection-type.js";
import { changesCounter } from "./counters.js";
import { changeDeque } from "./deque-methods.js";
import { isDequeValue, runDeque } from "./deques.js";
import { isDict, isDictValue, removeItem } from "./dictionaries.js";
import { raise } from "./raising.js";
import type {
  ArithmeticOperator,
  ClassDefinition,
  Expression,
  ExpressionOf,
  Node,
  Statement,
  StatementOf,
} from "./syntax.js";
import { expectedFor, hasOpenPlaces } from "./places.js";
import {
  isForeignField,
  isPattern,
  objectTargetOf,
  isOpenField,
  store,
  type Target,
  targetOf,
  targetType,
} from "./targets.js";
import { INTEGER, isList, OBJECT, type ValueType } from "./types.js";
import { adapted, isAny } from "./unions.js";
import { givesNothing, resultTypes, UNFINISHED } from "./versions.js";
import { deleteFrom, extend } from "./list-methods.js";
import { isListValue } from "./lists.js";
import { changesSet, isSetValue } from "./sets.js";

/** The functions of `any-code.ts` for the operators that change a list in place. */
const IN_PLACE: Readonly<Partial<Record<ArithmeticOperator, string>>> = { "+": "_add_to", "*": "_multiply_by" };

const ONLY_ELEMENTS = "'del' is only supported for a key of a dictionary and for elements of a list";
const NESTED_IMPORT = "an import inside of another statement is not supported";

/** `nested`: the statement stands inside another one, and what it assigns may not reach what follows. */
type Lower<K extends Statement["kind"]> = (body: PythonBody, statement: StatementOf<K>, nested: boolean) => void;

const unsupported =
  (what: string) =>
  (_: PythonBody, at: Node): never =>
    refuse(`${what} is not supported`, at);

const LOWER: { readonly [K in Statement["kind"]]: Lower<K> } = {
  typeAlias: unsupported("a type alias in the typed subset"),
  assert: unsupported("'assert'"),
  with: unsupported("'with'"),
  match: unsupported("'match' in the typed subset"),
  nonlocal: unsupported("'nonlocal'"),
  delete: (body, { targets }) => {
    for (const target of targets) {
      if (target.kind !== "index") return refuse(ONLY_ELEMENTS, target);
      typedOr(
        body,
        target,
        () => remove(body, target),
        () => deleteItem(body, body.value(target.object, OBJECT), body.value(target.index, OBJECT)),
      );
    }
  },
  declaration: unsupported("a declaration without a value"),
  function: (body, at, nested) => {
    if (body.owner || nested) refuse("a function inside of another statement is not supported", at);
    requireSignature(body, at);
    body.bind(at.name);
  },
  class: (body, at, nested) => {
    if (body.owner || nested) refuse("a class inside of another statement is not supported", at);
    if (body.module.exception(at.name)) return body.bind(at.name);
    const definition = body.module.definition(at.name) as ClassDefinition;
    requireMembers(body, definition);
    bindClass(body, definition);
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
    if (!TYPING.has(at.module) && !body.module.library(at.module))
      refuse(`the module '${at.module}' is not supported`, at);
    body.bind(at.local ?? at.module);
  },
  global: (body, at) => {
    if (!body.owner) refuse("'global' outside of a function has no effect and is not supported", at);
  },
  pass: () => {},
  future: () => {},
  expression: (body, { value }) => {
    if (value.kind !== "call") lowerExpression(body, value);
    else
      typedOr(
        body,
        value,
        () => lowerCall(body, value),
        () => callWithObjects(body, value),
      );
  },
  assign: (body, { target, annotation, value, also }, nested) => {
    if (also) {
      assignToAll(body, [target, ...also], value, !nested);
      return;
    }
    if (isPattern(target)) {
      assignEach(body, target, value, !nested);
      return;
    }
    const constant = target.kind === "name" && constantOf(body, target.name, value);
    if (constant) {
      body.define(target.name, constant);
      return;
    }
    if (annotation && target.kind === "name") body.declareType(target.name);
    const lowered = annotation
      ? lowerAs(body, value, body.typeNamed(annotation), "the value", isForeignField(body, target))
      : valueFor(body, target, value);
    store(body, target, lowered, !nested);
    // In a function Python does not evaluate it.
    if (annotation && !body.owner) requireBound(body, annotation);
  },
  augmented: (body, statement) =>
    typedOr(
      body,
      statement,
      () => augment(body, statement),
      () => augmentObject(body, statement, objectTargetOf(body, statement.target)),
    ),
  if: (body, statement, nested) => {
    const { condition, then, otherwise } = statement;
    const known = decided(body, condition);
    if (known !== undefined) {
      lowerStatements(body, known ? then : otherwise, nested);
      return;
    }
    const cond = conditionOf(body, statement, then);
    const before = body.bound;
    const [ifTrue, ifFalse] = [true, false].map((outcome) => factsWhere(body, condition, outcome));
    body.learn(ifTrue!);
    const thenCode = lowerBlock(body, returnsEmpty(body, condition, then) ? [emptyReturn(then[0]!)] : then);
    const afterThen = body.bound;
    body.bound = before;
    body.learn(ifFalse!);
    const elseCode = lowerBlock(body, otherwise);
    body.bound = meet(afterThen, body.bound);
    body.builder.emitIfStmt({ cond, then: thenCode, else: elseCode });
  },
  while: (body, statement) => {
    const { condition, body: statements } = statement;
    body.forget(assignedNames([statement]).locals);
    const isEndless = condition.kind === "bool" && condition.value;
    whileLoop(
      body,
      isEndless ? undefined : body.bound?.learning(factsWhere(body, condition, false)),
      () => conditionOf(body, statement, statements),
      () => {
        body.learn(factsWhere(body, condition, true));
        lowerStatements(body, statements, true);
      },
      loopElse(body, statement),
    );
  },
  for: (body, statement) => {
    const { target, iterable, body: statements } = statement;
    body.forget(assignedNames([statement]).locals);
    const { suspension } = body;
    if (!suspension?.isIn([statement])) {
      forEach(
        body,
        iterable,
        (value) => {
          body.ownership.within(
            () => store(body, target, value, !statement.otherwise.length),
            body.ownership.take([value]),
          );
          lowerStatements(body, statements, true);
        },
        loopElse(body, statement),
      );
      return;
    }
    // The iterator has to be there still when the code comes back.
    const iterator = suspension.held(() => iteratorOf(body, lowerIterable(body, iterable), iterable));
    whileLoop(
      body,
      body.bound,
      () => suspension.condition(statements, () => advance(body, iterator()).id),
      () => {
        suspension.unlessReturning(() => store(body, target, current(body, iterator()), false));
        lowerStatements(body, statements, true);
      },
      loopElse(body, statement),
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
    if (owner.definition.canPass) return returnAnswer(body, at, returns as OptionalType);
    const isNothing = (inferred || returns === "None") && givesNothing(body, at.value);
    if (isNothing) body.callFunction(at.value as ExpressionOf<"call">);
    if (inferred) {
      const nothing = at.value && !isNothing ? nothingOf(body, at.value) : "None";
      if (at.value && isEmptyList(at.value)) inferred.addEmpty(at);
      else if (nothing === undefined) {
        const types = resultTypes(body, at.value!);
        for (const type of types) inferred.add(type, at);
        inferred.isPartial ||= !types.length;
      } else inferred.addNothing(nothing, at);
      builder.emitEarlyReturn(null);
    } else if (returns !== "None") {
      const value = at.value ?? derived(at, ({ position }): Expression => ({ kind: "none", position }));
      body.returnValue(returnedValue(body, value, returns), (id) => builder.emitEarlyReturn(id));
    } else if (at.value && !isNothing && at.value.kind !== "none")
      refuse(`${owner.name}() has to declare the type of what it returns: def f() -> int`, at);
    else {
      body.initialization?.share(body.bound, at);
      body.ownership.releaseAll();
      builder.emitEarlyReturn(null);
    }
    body.bound = undefined;
  },
  raise: (body, statement) => {
    const { error } = statement;
    const isEnd = error?.kind === "name" && error.name === "StopIteration" && isOwnCode(body.module.name);
    if (isEnd) body.suspension!.pause();
    else raise(body, statement);
  },
  try: (body, statement) => guarded(body, statement, (nested) => lowerStatements(body, nested, true)),
  break: (body, at) => {
    const innermost = body.loops.at(-1) ?? refuse("'break' outside loop", at);
    innermost.breaks.push(body.bound);
    body.builder.emitBrLabel(innermost.breakLabel, "break");
    body.bound = undefined;
  },
  block: (body, { name, body: statements }) => {
    const { builder } = body;
    const own: Block = { label: builder.freshLoopLabel(), leaves: [] };
    body.blocks.set(name, own);
    const code = lowerBlock(body, statements);
    builder.emitLabeledBlock({ label: own.label, body: code });
    body.bound = own.leaves.reduce(meet, body.bound);
  },
  leave: (body, { name }) => {
    const { label, leaves } = body.blocks.get(name)!;
    leaves.push(body.bound);
    body.builder.emitBrLabel(label, "break");
    body.bound = undefined;
  },
  continue: (body, at) => {
    const innermost = body.loops.at(-1) ?? refuse("'continue' not properly in loop", at);
    body.builder.emitBrLabel(innermost.continueLabel, "continue");
    body.bound = undefined;
  },
};

function loopElse(body: PythonBody, { otherwise }: StatementOf<"for" | "while">): (() => void) | undefined {
  return otherwise.length ? () => lowerStatements(body, otherwise, true) : undefined;
}

/** `return` in an `__eq__` with `NotImplemented`, which is None there and has to be the whole value or an arm of a condition. */
function returnAnswer(body: PythonBody, at: StatementOf<"return">, returns: OptionalType): void {
  const { value } = at;
  if (value?.kind === "conditional") {
    lowerStatements(body, [derived(value, asBranches)], true);
    return;
  }
  const isPassed = value?.kind === "name" && value.name === "NotImplemented" && !body.isOwnName(value.name);
  if (!value) refuse("an __eq__ has to return a bool or NotImplemented", at);
  const answer = isPassed
    ? nothing(body, returns)
    : adapted(body, lowerAs(body, value!, "bool", "the returned value"), returns);
  body.returnValue(answer, (id) => body.builder.emitEarlyReturn(id));
  body.bound = undefined;
}

/** `return a if b else c` as an `if`. */
function asBranches({ condition, whenTrue, whenFalse, position }: ExpressionOf<"conditional">): StatementOf<"if"> {
  const arm = (value: Expression): readonly Statement[] => [{ kind: "return", value, position }];
  return { kind: "if", condition, then: arm(whenTrue), otherwise: arm(whenFalse), position };
}

function returnedValue(body: PythonBody, value: Expression, type: ValueType): PythonValue {
  const { versionOf, definition, name } = body.owner!;
  if (!versionOf || definition.returns) return lowerAs(body, value, type, "the returned value");
  const given = lowerExpression(body, value, type);
  const returned = adapted(body, given, type);
  if (returned.type === type) return returned;
  return body.objects!.knowledge.widenResult(name, type === "int" && returned.type === INTEGER ? INTEGER : OBJECT);
}

/** `first = second = value` */
function assignToAll(body: PythonBody, targets: readonly Expression[], value: Expression, once: boolean): void {
  if (!body.objects) refuse("an assignment to several targets is not supported", targets[0]!);
  const given = valueFor(body, targets[0]!, value);
  for (const each of targets) body.ownership.lend(given, () => store(body, each, given, once));
}

/** `del object[index]` */
function remove(body: PythonBody, target: ExpressionOf<"index">): void {
  const object = lowerExpression(body, target.object);
  if (hasAny(object)) runAny(body, "_delete_item", [object, lowerExpression(body, target.index)], target);
  else if (isListValue(object)) deleteFrom(body, object, target.index);
  else if (isDequeValue(object))
    runDeque(body, "_delete_item", [object, placeIn(body, lowerExpression(body, target.index), target)], target);
  else if (!isDictValue(object)) refuse(ONLY_ELEMENTS, target);
  else removeItem(body, object, lowerPart(body, target.index, object.type, 0, "the key", true), target);
}

/** `target operator= value` */
function augment(body: PythonBody, statement: StatementOf<"augmented">): void {
  const { target, operator, value } = statement;
  const written = targetOf(body, target, false);
  const old = written.read();
  if (old.type === OBJECT) {
    augmentObject(body, statement, written, old);
    return;
  }
  if (isListValue(old)) {
    if (operator !== "+") refuse(`'${operator}=' on a list, which changes it in place, is not supported`, target);
    extend(body, old, value);
    written.write(old);
    return;
  }
  if (isDequeValue(old)) {
    changeDeque(body, operator, old, value);
    written.write(old);
    return;
  }
  if (isSetValue(old) || isDictValue(old)) {
    const more = lowerExpression(body, value);
    const changes = isSetValue(old) ? changesSet : changesCounter;
    written.write(changes(body, operator, old, more, target) ? old : operated(body, operator, old, more, target));
    return;
  }
  const inPlace = hasAny(old) ? IN_PLACE[operator] : undefined;
  if (inPlace) {
    written.write(askAny(body, inPlace, [old, lowerExpression(body, value)], target));
    return;
  }
  const inside = withoutNothing(old.type);
  if (isList(inside) || isCollection(inside)) refuse(`'${operator}=' on a ${old.type} is not supported`, target);
  written.write(operated(body, operator, old, lowerExpression(body, value), target, `${operator}=`));
}

/** The same by CPython, whose objects can change in place. */
function augmentObject(
  body: PythonBody,
  { target, operator, value }: StatementOf<"augmented">,
  written: Target,
  old = written.read(),
): void {
  const left = body.ownership.kept(boxed(body, { ...old, source: target }, target));
  written.write(arithmetic(body, operator, left, body.value(value, OBJECT), target, true));
}

/** `a, b = value`: all values first, then the targets from left to right. */
function assignEach(body: PythonBody, target: ExpressionOf<"tuple" | "list">, value: Expression, once: boolean): void {
  const { elements } = target;
  // Two literals of the same length need no tuple between them.
  if (value.kind === "tuple" && value.elements.length === elements.length) {
    const values = value.elements.map((each, index) => body.ownership.kept(valueFor(body, elements[index]!, each)));
    elements.forEach((each, index) => store(body, each, values[index]!, once));
  } else store(body, target, lowerExpression(body, value), once);
}

/** The value of `value`, which is assigned to `target`. */
function valueFor(body: PythonBody, target: Expression, value: Expression): PythonValue {
  const known = targetType(body, target);
  if (target.kind === "name") {
    const isInferred = body.objects && body.isInferred(target.name);
    if (!known && body.objects && hasOpenPlaces(body.module))
      return lowerExpression(body, value, expectedFor(body, value, known));
    if (body.canChangeType(target.name) || isInferred) return lowerExpression(body, value, known);
  }
  if (isOpenField(body, target)) return lowerExpression(body, value, expectedFor(body, value, known));
  if (!known) return lowerExpression(body, value);
  return typedOr(
    body,
    target,
    () => {
      const held = target.kind === "index" ? targetType(body, target.object) : undefined;
      const container = held && withoutNothing(held);
      if (!container || isAny(container)) return lowerAs(body, value, known, "the value", isForeignField(body, target));
      return body.objects && isInferredList(body, target as ExpressionOf<"index">)
        ? lowerExpression(body, value, known)
        : lowerPart(body, value, container, isDict(container) ? 1 : 0, "the value");
    },
    () => body.value(value, OBJECT),
  );
}

/** Whether nobody declared the type of the list that `target` is an element of, so that it can hold objects instead. */
function isInferredList(body: PythonBody, target: ExpressionOf<"index">): boolean {
  let { object } = target;
  while (object.kind === "index") object = object.object;
  return object.kind === "name" && body.isInferred(object.name);
}

const isEmptyList = (value: Expression): boolean => value.kind === "list" && !value.elements.length;

/**
 * Whether `if condition: then` is `if not result: return result` for a list of the library's code, whose elements can be
 * of another type than those of the list that the function returns otherwise.
 */
function returnsEmpty(body: PythonBody, condition: Expression, [first, ...more]: readonly Statement[]): boolean {
  if (!body.owner?.constants || condition.kind !== "not" || condition.operand.kind !== "name") return false;
  if (more.length || first?.kind !== "return" || first.value?.kind !== "name") return false;
  const { name } = condition.operand;
  const type = body.typeOf(name);
  const isParameter = body.owner.definition.parameters.some((parameter) => parameter.name === name);
  return first.value.name === name && !isParameter && type !== undefined && isList(type);
}

const emptyReturn = ({ position }: Node): Statement => ({
  kind: "return",
  value: { kind: "list", elements: [], position },
  position,
});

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
  const lower = (): IrValueId => body.ownership.within(() => lowerCondition(body, statement.condition));
  return body.suspension?.isIn([statement]) ? body.suspension.condition(inside, lower) : lower();
}

/** Translate `statements` up to the first that control does not get to. */
export function lowerStatements(body: PythonBody, statements: readonly Statement[], nested: boolean): void {
  const lower = (statement: Statement): void =>
    body.ownership.within(() =>
      unlessOpen(body, statement, () =>
        unlessUnfinished(body, statement, () =>
          (LOWER[statement.kind] as Lower<Statement["kind"]>)(body, statement, nested),
        ),
      ),
    );
  if (body.suspension?.isIn(statements)) body.suspension.lower(statements, lower);
  else for (const statement of statements) if (body.bound) lower(statement);
}

/** While only types are looked for, go on behind a `statement` that needs one not known yet, if it gives no variable its type. */
function unlessUnfinished(body: PythonBody, statement: Statement, lower: () => void): void {
  const { bound } = body;
  try {
    lower();
  } catch (thrown) {
    const isKnown =
      statement.kind === "expression" ||
      statement.kind === "augmented" ||
      (statement.kind === "assign" && statement.target.kind === "name" && bound?.has(statement.target.name));
    if (thrown !== UNFINISHED || !body.inferred || !isKnown) throw thrown;
    body.bound = bound;
  }
}

/** Go on behind a `statement` that fails while the type inside of an empty literal is missing: the rest of the code can tell it. */
function unlessOpen(body: PythonBody, statement: Statement, lower: () => void): void {
  const { bound } = body;
  try {
    lower();
  } catch (thrown) {
    if (!(thrown instanceof PythonCompileError) || !body.objects?.knowledge.missesTypes) throw thrown;
    body.bound = bound;
    for (const block of blocksOf(statement)) lowerStatements(body, block, true);
  }
}

function blocksOf(statement: Statement): readonly (readonly Statement[])[] {
  switch (statement.kind) {
    case "block":
      return [statement.body];
    case "if":
      return [statement.then, statement.otherwise];
    case "while":
    case "for":
      return [statement.body, statement.otherwise];
    case "try":
      return [statement.body, ...statement.handlers.map(({ body }) => body), statement.otherwise, statement.last];
    default:
      return [];
  }
}

const lowerBlock = (body: PythonBody, statements: readonly Statement[]): IrInstr[] =>
  body.builder.collectBodyInstrs(() => lowerStatements(body, statements, true));
