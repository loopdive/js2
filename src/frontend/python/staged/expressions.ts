// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's expressions at compile time. */
import { deprecate } from "./standard/warnings.js";
import { localNamespace } from "./closures.js";
import { executeSource } from "./dynamic-source.js";
import { parameterScope } from "./type-parameters.js";
import { integer } from "./wide-integers.js";
import { refuse } from "../diagnostics.js";
import type { Expression, ExpressionOf, Node, Parameter } from "../syntax.js";
import { attributeIfAny, attributeOf } from "./attributes.js";
import { builtinValue } from "./builtin-namespace.js";
import { exact } from "./arithmetic.js";
import { chosen } from "./branches.js";
import { comprehended } from "./comprehensions.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, keyName } from "./dicts.js";
import { isPythonBuiltin } from "./python-names.js";
import { itemOf } from "./items.js";
import { literalOrder } from "./set-order.js";
import { iteratorOf, valuesOf as valuesIn } from "./iteration.js";
import { comparison, isItem, isKnownTrue, negation, operated, truth } from "./operators.js";
import { calculated, negated } from "./scalars.js";
import { Scope } from "./scope.js";
import { assign } from "./targets.js";
import { asciiOf, formatted, joined, reprOf, textOf } from "./text.js";
import {
  bool,
  complex,
  bytes,
  Cells,
  DictObject,
  float,
  FunctionObject,
  int,
  isComplex,
  isNumber,
  IteratorObject,
  type LaterList,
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

/** A suspended expression keeps prior operands outside Python's namespace. */
export class Captured {
  readonly kind = "name";
  readonly name = "";
  constructor(
    readonly position: Node["position"],
    readonly value: Value,
  ) {}
}
type Evaluate<K extends Expression["kind"]> = (
  run: Evaluator,
  scope: Scope,
  expression: ExpressionOf<K>,
  discard?: boolean,
) => Value;

const EVALUATE: { readonly [K in Expression["kind"]]: Evaluate<K> } = {
  int: (_, __, literal) =>
    literal.text && !Number.isSafeInteger(literal.value)
      ? integer(BigInt(literal.text))
      : exact(literal.value, literal),
  imaginary: (_, __, { value }) => complex(0, value),
  float: (_, __, { value }) => float(value),
  bool: (_, __, { value }) => bool(value),
  none: () => NONE,
  ellipsis: (run) => run.builtins.get("Ellipsis")!,
  bytes: (_, __, { value }) => bytes(value),
  str: (_, __, { value }) => str(value),
  name: (run, scope, at) => {
    if (at instanceof Captured) return at.value;
    const local = scope.find(at.name, at);
    if (local) return local;
    const value = builtinValue(run, at.name, at, scope.module.builtinDict);
    if (at.name === "super" && scope.method && value === run.builtins.get("super"))
      return {
        kind: "builtin",
        name: "super",
        call: (args, site) =>
          args.values.length || args.keywords.size
            ? run.call(run.builtins.get("super")!, args, site)
            : superOf(scope, site),
      };
    if (value) return value;
    if (!scope.module.builtinDict && isPythonBuiltin(at.name) && !run.builtins.has(at.name))
      return refuse(`'${at.name}' is not supported here`, at);
    return raise("NameError", `name '${at.name}' is not defined`, at);
  },
  tuple: (run, scope, { elements }) => tuple(valuesOf(run, scope, elements)),
  list: (run, scope, { elements }) => new ListObject(valuesOf(run, scope, elements)),
  set: (run, scope, at) => {
    const set = new DictObject("set");
    for (const value of valuesOf(run, scope, at.elements)) enter(set, value, NONE, at, run);
    literalOrder(run, set, at.elements, at);
    return set;
  },
  dict: (run, scope, at) => {
    const dict = new DictObject();
    for (const { key, value } of at.entries) {
      const name = key && evaluate(run, scope, key);
      const given = evaluate(run, scope, value);
      if (name) enter(dict, name, given, key!, run);
      else for (const [name, one] of mappingEntries(run, given, value)) enter(dict, name, one, at, run);
    }
    return dict;
  },
  named: (run, scope, { target, value }) => {
    const given = evaluate(run, scope, value);
    assign(run, scope.function, target, given);
    return given;
  },
  await: (_, __, at) => refuse("'await' outside resumable code", at),
  yield: (_, __, at) => refuse("'yield' is not supported here", at),
  starred: (_, __, at) => refuse("'*' is not supported here", at),
  slice: (run, scope, { start, stop, step }) => {
    const bound = (value: Expression | undefined): Value => (value ? evaluate(run, scope, value) : NONE);
    return { kind: "slice", start: bound(start), stop: bound(stop), step: bound(step) };
  },
  comprehension: (run, scope, at) => comprehended(run, scope, at),
  lambda: (run, scope, { parameters, body, position }) =>
    functionOf(run, scope, "<lambda>", parameters, [{ kind: "return", value: body, position }], body),
  format: (run, scope, at) => {
    const { parts } = at;
    if (at.template) {
      const cls = run.importModule("_template", at).cells.get("Template")!;
      return run.call(cls, { values: parts.map((part) => evaluate(run, scope, part)), keywords: new Map() }, at);
    }
    return joined(
      run,
      parts.map((part) => {
        const value = evaluate(run, scope, part);
        return value.kind === "instance" ? formatted(run, value, "", part) : textOf(run, value, part);
      }),
    );
  },
  formatted: (run, scope, at) => {
    const given = evaluate(run, scope, at.value);
    if (at.expressionText !== undefined) {
      const cls = run.importModule("_template", at).cells.get("Interpolation")!;
      const spec = evaluate(run, scope, at.spec);
      return run.call(
        cls,
        {
          values: [given, str(at.expressionText), at.conversion ? str(at.conversion) : NONE, spec],
          keywords: new Map(),
        },
        at,
      );
    }
    const value =
      at.conversion === "a"
        ? asciiOf(run, given, at)
        : at.conversion === "r"
          ? reprOf(run, given, at)
          : at.conversion === "s"
            ? textOf(run, given, at)
            : given;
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
    if (itemComparison(at.left, at.right)) {
      const first = evaluate(run, scope, at.left.operands[0]!);
      const second = evaluate(run, scope, at.left.operands[1]!);
      if (first.kind === "dynamic" || second.kind === "dynamic") requireKnownIdentity(first, second, at.left);
      return isItem(run, first, second, at.right);
    }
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
  call: (run, scope, at, discard) => {
    const callee = evaluate(run, scope, at.callee);
    const { values, keywords } = argumentsOf(run, scope, at.args, at.keywords, callee);
    run.residual.position = run.lineOf(scope, at);
    if (!values.length && !keywords.size) {
      if (callee === run.builtins.get("locals")) return localNamespace(scope);
      if (callee === run.builtins.get("globals")) return scope.module.namespace;
    }
    if (values.length >= 1 && values.length <= 3) {
      if (callee === run.builtins.get("eval") && !keywords.size)
        return executeSource(run, scope, true, values, undefined, at);
      if (callee === run.builtins.get("exec") && (!keywords.size || (keywords.size === 1 && keywords.has("closure"))))
        return executeSource(run, scope, false, values, keywords.get("closure"), at);
    }
    if (callee === run.builtins.get("dir") && !values.length && !keywords.size)
      return new ListObject([...scope.cells.keys()].sort().map(str));
    return run.call(callee, { values, keywords }, at, discard);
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
  if (sign === "~" && value.kind === "bool")
    deprecate(
      run,
      "Bitwise inversion '~' on bool is deprecated and will be removed in Python 3.16. " +
        "This returns the bitwise inversion of the underlying int object and is usually not what you expect from negating " +
        "a bool. Use the 'not' operator for boolean negation or ~int(x) if you really want the bitwise inversion of the underlying int.",
      at,
    );
  if (value.kind === "instance" && value.complexValue && !value.type.find(special)) value = value.complexValue;
  if (
    ["none", "str", "bytes", "list", "tuple", "dict", "bytearray", "range"].includes(value.kind) ||
    (sign === "~" && value.kind === "float")
  )
    return raise("TypeError", `bad operand type for unary ${sign}: '${typeName(value)}'`, at);
  if (isComplex(value)) {
    if (sign === "+") return value;
    if (sign !== "-") return raise("TypeError", "bad operand type for unary ~: 'complex'", at);
    return value.kind === "complex"
      ? complex(-value.real, -value.imag)
      : {
          kind: value.kind,
          real: negated(run.residual, value.real, at),
          imag: negated(run.residual, value.imag, at),
        };
  }
  if (value.kind === "split integer")
    return sign === "+" ? value : operated(run, "-", int(sign === "-" ? 0 : -1), value, at);
  if (value.kind === "wide") return sign === "+" ? value : integer(sign === "-" ? -value.value : ~value.value);
  return (
    (isNumber(value) ? ofNumber(value) : run.special(value, special, [], at)) ??
    refuse(`'${sign}' of a ${typeName(value)} is not supported`, at)
  );
}

/** Python's identity-or-equality idiom. Reading the same two names again has
 * no side effects. The disjunction can be known even when interning is not. */
function itemComparison(left: Expression, right: Expression): left is ExpressionOf<"comparison"> {
  if (left.kind !== "comparison" || right.kind !== "comparison") return false;
  return (
    left.operators.length === 1 &&
    left.operators[0] === "is" &&
    right.operators.length === 1 &&
    right.operators[0] === "==" &&
    left.operands.every((operand, i) => {
      const other = right.operands[i];
      return operand.kind === "name" && other?.kind === "name" && operand.name === other.name;
    })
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

export function evaluate(run: Evaluator, scope: Scope, expression: Expression, discard = false): Value {
  // A completed expression replaces its operands on the Python value stack.
  const base = run.operands?.length ?? 0;
  const value = (EVALUATE[expression.kind] as Evaluate<Expression["kind"]>)(run, scope, expression, discard);
  if (
    run.candidates &&
    (value.kind === "list" ||
      value.kind === "dict" ||
      value.kind === "instance" ||
      value.kind === "set" ||
      value.kind === "slice")
  )
    run.candidates.add(value);
  if (run.operands) {
    run.operands.length = base;
    if (
      value.kind !== "int" &&
      value.kind !== "float" &&
      value.kind !== "bool" &&
      value.kind !== "str" &&
      value.kind !== "bytes" &&
      value.kind !== "none"
    )
      run.operands.push(value);
  }
  return value;
}

export const truthOf = (run: Evaluator, scope: Scope, expression: Expression): Scalar =>
  truth(run, evaluate(run, scope, expression), expression);

/** Evaluate the positional group first, then merge keyword sources in order. */
export function argumentsOf(
  run: Evaluator,
  scope: Scope,
  args: readonly Expression[],
  named: ExpressionOf<"call">["keywords"],
  callee?: Value,
) {
  const values = valuesOf(run, scope, args);
  const keywords = new Map<string, Value>();
  // The merge precedes the call's string-key check, even for repeated non-string keys.
  let other: Set<string> | undefined;
  for (const { name, value } of named) {
    const given = evaluate(run, scope, value);
    const add = (key: string, one: Value) => {
      if (keywords.has(key)) duplicate(run, callee, key, value);
      keywords.set(key, one);
    };
    if (name !== undefined) add(name, given);
    else
      for (const [key, one] of mappingEntries(run, given, value)) {
        if (key.kind === "str") add(key.value, one);
        else {
          const id = keyName(key, value);
          other ??= new Set();
          if (other.has(id)) {
            const text = textOf(run, key, value);
            if (text.kind !== "str") refuse("a repeated keyword must be known", value);
            duplicate(run, callee, text.value, value);
          }
          other.add(id);
        }
      }
  }
  if (other) return raise("TypeError", "keywords must be strings", named.at(-1)!.value);
  return { values, keywords };
}

function duplicate(run: Evaluator, callee: Value | undefined, key: string, at: Node): never {
  const owner = callee?.kind === "method" ? callee.callee : callee;
  let prefix = "";
  if (owner?.kind === "function") {
    const module = attributeOf(run, owner, "__module__", at);
    prefix = (module.kind === "str" ? module.value + "." : "") + owner.qualifiedName + "() ";
  } else if (owner?.kind === "builtin" || owner?.kind === "class") prefix = owner.name + "() ";
  return raise("TypeError", prefix + `got multiple values for keyword argument '${key}'`, at);
}

function* mappingEntries(run: Evaluator, given: Value, at: Node): Generator<readonly [Value, Value]> {
  if (given.kind === "dict") {
    yield* given.entries();
    return;
  }
  const keys = given.kind === "instance" && attributeIfAny(run, given, "keys", at);
  if (!keys) return raise("TypeError", `'${typeName(given)}' object is not a mapping`, at);
  const names = run.call(keys, { values: [], keywords: new Map() }, at);
  for (const name of run.iterate(names, at)) yield [name, itemOf(run, given, name, at)];
}

function valuesOf(run: Evaluator, scope: Scope, elements: readonly Expression[]): readonly Value[] {
  return elements.flatMap((element) =>
    element.kind === "starred"
      ? run.iterate(evaluate(run, scope, element.value), element)
      : [evaluate(run, scope, element)],
  );
}

function superOf(scope: Scope, at: Node): Value {
  const { self } = scope.method!;
  const owner = scope.find("__class__", at);
  if (owner?.kind !== "class") return raise("RuntimeError", "super(): __class__ is not a type", at);
  return { kind: "super", self: self!, owner };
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
  const params = "typeParameters" in at ? at.typeParameters : undefined;
  const outer = params ? parameterScope(run, scope, params).inside : scope.inside;
  const fn = new FunctionObject(name, parameters, defaults, body, outer, at, scope.qualified(name));
  if (params) fn.properties.set("__type_params__", tuple([...outer.cells.values()]));
  return fn;
}
