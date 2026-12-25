// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's expressions at compile time. */
import { refuse } from "../diagnostics.js";
import type { ComprehensionClause, Expression, ExpressionOf, Node, Parameter } from "../syntax.js";
import { attributeOf } from "./attributes.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { keyName } from "./functions.js";
import { isPythonBuiltin } from "./python-names.js";
import { itemOf } from "./items.js";
import { generated, iteratorOf, valuesOf as valuesIn } from "./iteration.js";
import { collected } from "./loops.js";
import { comparison, isKnownTrue, negation, operated, truth } from "./operators.js";
import { negated } from "./scalars.js";
import { Scope } from "./scope.js";
import { assign } from "./targets.js";
import { formatted, joined, reprOf, textOf } from "./text.js";
import {
  bool,
  Cells,
  DictObject,
  float,
  FunctionObject,
  int,
  isNumber,
  IteratorObject,
  ListObject,
  NONE,
  type Scalar,
  str,
  tuple,
  isSame,
  typeName,
  type Value,
} from "./values.js";

type Evaluate<K extends Expression["kind"]> = (run: Evaluator, scope: Scope, expression: ExpressionOf<K>) => Value;

const EVALUATE: { readonly [K in Expression["kind"]]: Evaluate<K> } = {
  int: (_, __, { value }) => int(value),
  float: (_, __, { value }) => float(value),
  bool: (_, __, { value }) => bool(value),
  none: () => NONE,
  ellipsis: () => ({ kind: "ellipsis" }),
  str: (_, __, { value }) => str(value),
  name: (run, scope, at) => {
    if (at.name === "super" && scope.method) return { kind: "builtin", name: "super", call: () => superOf(scope) };
    return (
      scope.find(at.name, at) ??
      run.builtins.get(at.name) ??
      (isPythonBuiltin(at.name) ? refuse(`'${at.name}' is not supported here`, at) : undefined) ??
      raise("NameError", `name '${at.name}' is not defined`, at)
    );
  },
  tuple: (run, scope, { elements }) => tuple(valuesOf(run, scope, elements)),
  list: (run, scope, { elements }) => new ListObject(valuesOf(run, scope, elements)),
  set: (run, scope, at) => {
    const set = new DictObject("set");
    for (const value of valuesOf(run, scope, at.elements)) enter(set, value, NONE, at);
    return set;
  },
  dict: (run, scope, at) => {
    const dict = new DictObject();
    for (const { key, value } of at.entries) {
      const given = evaluate(run, scope, value);
      if (key) enter(dict, evaluate(run, scope, key), given, key);
      else if (given.kind === "dict")
        for (const [name, one] of given.cells) enter(dict, given.keys.get(name)!, one, at);
      else refuse(`'**' of a ${typeName(given)} is not supported`, value);
    }
    return dict;
  },
  starred: (_, __, at) => refuse("'*' is not supported here", at),
  slice: (run, scope, { start, stop, step }) => {
    const bound = (value: Expression | undefined): Value => (value ? evaluate(run, scope, value) : NONE);
    return { kind: "slice", start: bound(start), stop: bound(stop), step: bound(step) };
  },
  comprehension: (run, scope, at) => comprehended(run, scope, at),
  lambda: (run, scope, { parameters, body, position }) =>
    functionOf(run, scope, "<lambda>", parameters, [{ kind: "return", value: body, position }], body),
  format: (run, scope, { parts }) =>
    joined(
      run,
      parts.map((part) => textOf(run, evaluate(run, scope, part), part)),
    ),
  formatted: (run, scope, at) => {
    const given = evaluate(run, scope, at.value);
    const value =
      at.conversion === "r" ? reprOf(run, given, at) : at.conversion === "s" ? textOf(run, given, at) : given;
    const spec = evaluate(run, scope, at.spec);
    return formatted(run, value, spec.kind === "str" ? spec.value : refuse("this format is not supported", at), at);
  },
  negate: (run, scope, at) => {
    const value = evaluate(run, scope, at.operand);
    if (isNumber(value)) return negated(run.residual, value, at);
    return run.special(value, "__neg__", [], at) ?? refuse(`'-' of a ${typeName(value)} is not supported`, at);
  },
  not: (run, scope, { operand }) => negation(run, truthOf(run, scope, operand)),
  arithmetic: (run, scope, at) =>
    operated(run, at.operator, evaluate(run, scope, at.left), evaluate(run, scope, at.right), at),
  and: (run, scope, at) => {
    const left = evaluate(run, scope, at.left);
    return chosen(
      run,
      truth(run, left, at),
      () => evaluate(run, scope, at.right),
      () => left,
      at,
    );
  },
  or: (run, scope, at) => {
    const left = evaluate(run, scope, at.left);
    return chosen(
      run,
      truth(run, left, at),
      () => left,
      () => evaluate(run, scope, at.right),
      at,
    );
  },
  comparison: (run, scope, at) => {
    const next = (left: Value, index: number): Value => {
      const right = evaluate(run, scope, at.operands[index + 1]!);
      const operator = at.operators[index]!;
      if (operator.startsWith("is") && !scope.module.isLibrary) requireKnownIdentity(left, right, at);
      const result = comparison(run, operator, left, right, at);
      if (index + 1 === at.operators.length) return result;
      return chosen(
        run,
        truth(run, result, at),
        () => next(right, index + 1),
        () => result,
        at,
      );
    };
    return next(evaluate(run, scope, at.operands[0]!), 0);
  },
  conditional: (run, scope, at) =>
    chosen(
      run,
      truthOf(run, scope, at.condition),
      () => evaluate(run, scope, at.whenTrue),
      () => evaluate(run, scope, at.whenFalse),
      at,
    ),
  attribute: (run, scope, at) => attributeOf(run, evaluate(run, scope, at.object), at.name, at),
  index: (run, scope, at) => itemOf(run, evaluate(run, scope, at.object), evaluate(run, scope, at.index), at),
  call: (run, scope, at) => {
    const callee = evaluate(run, scope, at.callee);
    const values = valuesOf(run, scope, at.args);
    const keywords = new Map<string, Value>();
    for (const { name, value } of at.keywords) {
      const given = evaluate(run, scope, value);
      if (name !== undefined) keywords.set(name, given);
      else if (given.kind === "dict")
        for (const [key, one] of given.cells) keywords.set(nameOfKey(given, key, value), one);
      else refuse(`'**' of a ${typeName(given)} is not supported`, value);
    }
    run.residual.position = run.lineOf(scope, at);
    return run.call(callee, { values, keywords }, at);
  },
};

/** For the library, `is` asks what surely is the same at compile time. In a program it has Python's meaning. */
function requireKnownIdentity(left: Value, right: Value, at: Node): void {
  const isLater = left.kind === "dynamic" || right.kind === "dynamic";
  if (isLater && typeName(left) === typeName(right) && !isSame(left, right))
    refuse("whether two values known only at run time are the same object is not supported", at);
}

export const evaluate = (run: Evaluator, scope: Scope, expression: Expression): Value =>
  (EVALUATE[expression.kind] as Evaluate<Expression["kind"]>)(run, scope, expression);

export const truthOf = (run: Evaluator, scope: Scope, expression: Expression): Scalar =>
  truth(run, evaluate(run, scope, expression), expression);

function valuesOf(run: Evaluator, scope: Scope, elements: readonly Expression[]): readonly Value[] {
  return elements.flatMap((element) =>
    element.kind === "starred"
      ? run.iterate(evaluate(run, scope, element.value), element)
      : [evaluate(run, scope, element)],
  );
}

function superOf(scope: Scope): Value {
  const { callee, self } = scope.method!;
  return { kind: "super", self: self!, owner: callee.owner! };
}

function nameOfKey(dict: DictObject, key: string, at: Expression): string {
  const name = dict.keys.get(key)!;
  return name.kind === "str" ? name.value : refuse("keywords must be strings", at);
}

function enter(dict: DictObject, key: Value, value: Value, at: Expression): void {
  const name = keyName(key, at);
  if (!dict.cells.has(name)) dict.keys.set(name, key);
  dict.cells.set(name, value);
}

/** A function with the defaults that it has where its definition runs. */
export function functionOf(
  run: Evaluator,
  scope: Scope,
  name: string,
  parameters: readonly Parameter[],
  body: FunctionObject["body"],
  at: FunctionObject["definition"],
): FunctionObject {
  const defaults = new Map(
    parameters.flatMap(({ name: parameter, standard }) =>
      standard ? [[parameter, evaluate(run, scope, standard)] as const] : [],
    ),
  );
  return new FunctionObject(name, parameters, defaults, body, scope.inside, at);
}

function comprehended(run: Evaluator, outer: Scope, at: ExpressionOf<"comprehension">): Value {
  const cells: Cells = new Cells();
  const scope = new Scope(cells, outer.inside, outer.module);
  const [first] = at.clauses;
  const iterable = evaluate(run, outer, first!.iterable);
  const makesList = at.result === "list" || at.result === "generator";
  if (iterable.kind === "dynamic" && makesList && at.clauses.length === 1 && !first!.conditions.length)
    return collected(run, iterable, at, (item) => {
      assign(run, scope, first!.target, item);
      return evaluate(run, scope, at.element);
    });
  const outermost = iteratorOf(run, iterable, first!.iterable);
  if (at.result !== "generator") return collectedNow(run, scope, at, outermost);
  if (at.clauses.length === 1) return lazily(run, scope, at, outermost);
  const values = tuple([...valuesIn(outermost, first!.iterable)]);
  return generated(
    run,
    at,
    () => (collectedNow(run, scope, at, iteratorOf(run, values, first!.iterable)) as ListObject).items,
  );
}

/** A generator with one `for`, which makes each value when it is asked for. */
function lazily(run: Evaluator, scope: Scope, at: ExpressionOf<"comprehension">, outermost: IteratorObject): Value {
  const { target, conditions } = at.clauses[0]!;
  return new IteratorObject("generator", (node) => {
    for (const value of valuesIn(outermost, node)) {
      assign(run, scope, target, value);
      if (conditions.every((condition) => isKnownTrue(run, evaluate(run, scope, condition), condition)))
        return evaluate(run, scope, at.element);
    }
    return undefined;
  });
}

function collectedNow(
  run: Evaluator,
  scope: Scope,
  at: ExpressionOf<"comprehension">,
  outermost: IteratorObject,
): ListObject | DictObject {
  const items: Value[] = [];
  const dict = new DictObject(at.result === "set" ? "set" : "dict");
  const visit = ([clause, ...inner]: readonly ComprehensionClause[], given?: IteratorObject): void => {
    if (clause) {
      const { target, iterable, conditions } = clause;
      const values = given ?? iteratorOf(run, evaluate(run, scope, iterable), iterable);
      for (const value of valuesIn(values, iterable)) {
        assign(run, scope, target, value);
        if (conditions.every((condition) => isKnownTrue(run, evaluate(run, scope, condition), condition))) visit(inner);
      }
    } else if (at.key) enter(dict, evaluate(run, scope, at.key), evaluate(run, scope, at.element), at);
    else if (at.result === "set") enter(dict, evaluate(run, scope, at.element), NONE, at);
    else items.push(evaluate(run, scope, at.element));
  };
  visit(at.clauses, outermost);
  return at.key || at.result === "set" ? dict : new ListObject(items);
}
