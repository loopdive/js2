// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's expressions at compile time. */
import { refuse } from "../diagnostics.js";
import type { Expression, ExpressionOf, Node, Parameter } from "../syntax.js";
import { attributeOf } from "./attributes.js";
import { exact } from "./arithmetic.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { keyName } from "./dicts.js";
import { isPythonBuiltin } from "./python-names.js";
import { itemOf } from "./items.js";
import { enter } from "./dicts.js";
import { iteratorOf, valuesOf as valuesIn } from "./iteration.js";
import { collected, elementType } from "./loops.js";
import { comparison, isKnownTrue, negation, operated, truth } from "./operators.js";
import { calculated, negated } from "./scalars.js";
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
  type Tuple,
  isSame,
  typeName,
  type Value,
} from "./values.js";

type Evaluate<K extends Expression["kind"]> = (run: Evaluator, scope: Scope, expression: ExpressionOf<K>) => Value;

const EVALUATE: { readonly [K in Expression["kind"]]: Evaluate<K> } = {
  int: (_, __, literal) => exact(literal.value, literal),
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
      const name = key && evaluate(run, scope, key);
      const given = evaluate(run, scope, value);
      if (name) enter(dict, name, given, key!);
      else if (given.kind === "dict") for (const [name, one] of given.entries()) enter(dict, name, one, at);
      else refuse(`'**' of a ${typeName(given)} is not supported`, value);
    }
    return dict;
  },
  named: (run, scope, { target, value }) => {
    const given = evaluate(run, scope, value);
    assign(run, scope.function, target, given);
    return given;
  },
  yield: (_, __, at) => refuse("'yield' is not supported here", at),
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
  negate: (run, scope, at) =>
    signed(run, evaluate(run, scope, at.operand), "-", "__neg__", at, (value) => negated(run.residual, value, at)),
  // A truth value becomes a number.
  plus: (run, scope, at) =>
    signed(run, evaluate(run, scope, at.operand), "+", "__pos__", at, (value) =>
      calculated(run.residual, "+", int(0), value, at),
    ),
  invert: (run, scope, at) =>
    signed(run, evaluate(run, scope, at.operand), "~", "__invert__", at, (value) =>
      typeName(value) === "float" ? undefined : calculated(run.residual, "-", int(-1), value, at),
    ),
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
      const named = (key: string, one: Value): void => {
        if (keywords.has(key)) refuse(`the keyword argument '${key}' is given twice`, value);
        keywords.set(key, one);
      };
      if (name !== undefined) named(name, given);
      else if (given.kind === "dict")
        for (const [key, one] of given.entries())
          named(key.kind === "str" ? key.value : refuse("keywords must be strings", value), one);
      else refuse(`'**' of a ${typeName(given)} is not supported`, value);
    }
    run.residual.position = run.lineOf(scope, at);
    return run.call(callee, { values, keywords }, at);
  },
};

/** `sign` in front of `value`: what `ofNumber` makes of a number, or the method `special` of an object. */
function signed(
  run: Evaluator,
  value: Value,
  sign: string,
  special: string,
  at: Node,
  ofNumber: (value: Scalar) => Value | undefined,
): Value {
  return (
    (isNumber(value) ? ofNumber(value) : run.special(value, special, [], at)) ??
    refuse(`'${sign}' of a ${typeName(value)} is not supported`, at)
  );
}

/** Python has one object for each of these numbers. */
const isSmall = (value: number): boolean => value >= -5 && value <= 256;

/** For the library, `is` asks what surely is the same at compile time. In a program it has Python's meaning. */
function requireKnownIdentity(left: Value, right: Value, at: Node): void {
  const isLater = left.kind === "dynamic" || right.kind === "dynamic";
  const isShared = ["none", "bool", "ellipsis"].includes(left.kind) || (left.kind === "int" && isSmall(left.value));
  const isCopy = left !== right && !isShared && isSame(left, right);
  if (isCopy || (isLater && typeName(left) === typeName(right) && !isSame(left, right)))
    refuse("whether these are the same object is not supported", at);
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
  return new FunctionObject(name, parameters, defaults, body, scope.inside, at, scope.qualified(name));
}

function comprehended(run: Evaluator, outer: Scope, at: ExpressionOf<"comprehension">): Value {
  const cells: Cells = new Cells();
  const scope = new Scope(cells, outer.inside, outer.module);
  const [first] = at.clauses;
  const iterable = evaluate(run, outer, first!.iterable);
  const makesList = at.result === "list" || at.result === "generator";
  if (iterable.kind === "dynamic" && makesList && at.clauses.length === 1 && !first!.conditions.length)
    return collected(run, run.residual.of(iterable), run.residual.fresh(elementType(iterable)), at, (item) => {
      assign(run, scope, first!.target, item);
      return evaluate(run, scope, at.element);
    });
  const values = lazily(run, scope, at, iteratorOf(run, iterable, first!.iterable));
  if (at.result === "generator") return values;
  if (makesList) return new ListObject([...valuesIn(values, at)]);
  const made = new DictObject(at.key ? "dict" : "set");
  for (const entry of valuesIn(values, at)) {
    const [key, value] = at.key ? (entry as Tuple).items : [entry, NONE];
    enter(made, key!, value!, at);
  }
  return made;
}

/** The elements of a comprehension, each made when it is asked for: a tuple of key and value for a dict. */
function lazily(
  run: Evaluator,
  scope: Scope,
  at: ExpressionOf<"comprehension">,
  outermost: IteratorObject,
): IteratorObject {
  // The iterators of the clauses that run, by their number, and that of the innermost one.
  const state = new Cells([
    ["0", outermost],
    ["depth", int(0)],
  ]);
  const last = at.clauses.length - 1;
  const goTo = (depth: number): void => run.heap.set(state, "depth", int(depth));
  return new IteratorObject("generator", (node) => {
    const start = state.get("depth")!;
    if (start.kind !== "int") return refuse("the position of this generator is known only at run time", node);
    let depth = start.value;
    while (depth >= 0) {
      const { target, conditions } = at.clauses[depth]!;
      const value = (state.get(String(depth)) as IteratorObject).next(node);
      if (!value) {
        goTo(--depth);
        continue;
      }
      assign(run, scope, target, value);
      if (!conditions.every((condition) => isKnownTrue(run, evaluate(run, scope, condition), condition))) continue;
      if (depth === last) {
        const key = at.key && evaluate(run, scope, at.key);
        const element = evaluate(run, scope, at.element);
        return key ? tuple([key, element]) : element;
      }
      const { iterable } = at.clauses[depth + 1]!;
      goTo(++depth);
      run.heap.set(state, String(depth), iteratorOf(run, evaluate(run, scope, iterable), iterable));
    }
    return undefined;
  });
}
