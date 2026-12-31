// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What makes the missing values of a `defaultdict`. The program gives it as a class or a `lambda`. Here it is a constant,
 * which the dictionary holds, or the empty value of the type that its values have.
 */
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { classNamed, emptyCallOf, isEmpty, typeBy } from "./literals.js";
import { isConstant } from "./constant-expressions.js";
import { textConstant, truthConstant } from "./constants.js";
import { elementAt } from "./containers.js";
import { isDeque, newDeque } from "./deques.js";
import { refuse } from "./diagnostics.js";
import { type DictType, type DictValue, isDict, makerOf, newDict } from "./dictionaries.js";
import { emptyTypeOf } from "./empty-literals.js";
import { callWithout, emptyLiteral } from "./empty-values.js";
import { newList } from "./lists.js";
import type { InternalCall } from "./library.js";
import { floatConstant, intConstant } from "./numbers.js";
import { i32 } from "./objects/runtime.js";
import { isOptional } from "./optionals.js";
import { isSet, newSet } from "./sets.js";
import type { Expression, ExpressionOf, Node } from "./syntax.js";
import { fullNameOf } from "./type-names.js";
import { isInt, isList, listOf, type ValueType } from "./types.js";
import { adapted, isUnion } from "./unions.js";

/** How a `defaultdict` shows what makes its values. */
const Shown = { none: 0, class: 1, lambda: 2 } as const;

/** What the program writes to make a missing value. */
interface Factory {
  readonly shown: number;
  /** Undefined for None, which makes nothing. */
  readonly made: Expression | undefined;
}

function factoryOf(body: PythonBody, at: Expression | undefined): Factory {
  if (!at || at.kind === "none") return { shown: Shown.none, made: undefined };
  if (at.kind === "lambda" && !at.parameters.length) {
    const { body: made } = at;
    const isBare = made.kind === "call" && !made.args.length && !made.keywords.length;
    return { shown: Shown.lambda, made: isBare ? factoryOf(body, made.callee).made : made };
  }
  const literal = at.kind === "name" && !body.isOwnName(at.name) ? emptyLiteral(at.name, at) : undefined;
  if (literal) return { shown: Shown.class, made: literal };
  const named = classNamed(body, at);
  if (!named || named === "defaultdict")
    return refuse("the factory of a defaultdict has to be a class of Python such as list, or a lambda", at);
  return { shown: Shown.class, made: callWithout(at) };
}

/** Whether `made` is the empty value of its type, as `emptyOf` makes it. */
function isEmptyValue(body: PythonBody, made: Expression): boolean {
  if (!isEmpty(body, made)) return false;
  if (made.kind !== "call") return true;
  if (emptyCallOf(body, made) !== "defaultdict") return !made.keywords.length;
  const { shown, made: inside } = factoryOf(body, made.args[0]);
  return shown === Shown.class && inside !== undefined;
}

/** The empty value of `type`, which a class makes; undefined for other types. */
function emptyOf(body: PythonBody, type: ValueType): PythonValue | undefined {
  if (isInt(type)) return adapted(body, intConstant(body, 0), type);
  if (type === "float") return { type, id: floatConstant(body, 0) };
  if (type === "bool") return truthConstant(body, false);
  if (type === "str") return textConstant(body, "");
  if (isList(type)) return newList(body, type, []);
  if (isSet(type)) return newSet(body, type);
  if (isDeque(type)) return newDeque(body, type);
  if (!isDict(type)) return undefined;
  if (!type.holder) return newDict(body, type);
  return newDict(body, type, makerWith(body, type, [], Shown.class));
}

const makerWith = (
  body: PythonBody,
  type: DictType,
  constants: readonly PythonValue[],
  shown: number,
): readonly PythonValue[] => [newList(body, listOf(type.value), constants), intConstant(body, shown)];

/** `defaultdict(factory)` of the type `wanted` if that is known. */
export function newDefaultDict(
  body: PythonBody,
  factory: Expression | undefined,
  wanted: DictType | undefined,
  at: Node,
): DictValue {
  const { shown, made } = factoryOf(body, factory);
  const value = made ? typeBy(body, () => body.value(made, wanted?.value)) : wanted?.value;
  if (!value)
    return refuse("a defaultdict without a factory needs a type: name: defaultdict[str, int] = defaultdict()", at);
  const type = wanted ?? emptyTypeOf(body, "defaultdict", value, at);
  if (!made) return newDict(body, type, makerWith(body, type, [], shown));
  if (wanted && value !== wanted.value) refuse(`the factory of a ${type} makes a value of type ${value}`, made);
  const isHeld = isFixed(body, made);
  if (!isHeld && !isEmptyValue(body, made))
    refuse("what the factory of a defaultdict makes has to be a constant or empty", made);
  // The empty value and the name of the class come from the type of the values, which says only one here.
  if (!(isHeld && shown === Shown.lambda) && (isOptional(type.value) || isUnion(type.value)))
    refuse(`a ${type} needs a lambda with a constant or no factory`, made);
  return newDict(body, type, makerWith(body, type, isHeld ? [body.value(made, type.value)] : [], shown));
}

/**
 * Whether `made` is the same value each time and never raises an exception, which the program would see too early: a
 * constant, `float("inf")` or `math.inf`.
 */
function isFixed(body: PythonBody, made: Expression): boolean {
  switch (made.kind) {
    case "negate":
      return isFixed(body, made.operand);
    case "tuple":
      return made.elements.every((element) => isFixed(body, element));
    case "arithmetic":
      return isFixed(body, made.left) && isFixed(body, made.right) && isSafe(made);
    case "attribute":
      return body.libraryNamed(made.object) !== undefined;
    case "call": {
      const { callee, args } = made;
      const [text, ...others] = args;
      if (callee.kind !== "name" || callee.name !== "float" || body.isOwnName("float") || others.length) return false;
      return text !== undefined && (text.kind === "str" ? FLOAT.test(text.value) : isNumber(text));
    }
    default:
      return isConstant(made);
  }
}

const FLOAT = /^[+-]?(\d+(\.\d*)?|inf|infinity|nan)$/i;
const isNumber = (at: Expression): at is ExpressionOf<"int" | "float"> => at.kind === "int" || at.kind === "float";

/** Whether the operation cannot raise an exception: it could divide by zero or be too large. */
function isSafe({ operator, left, right }: ExpressionOf<"arithmetic">): boolean {
  if (["+", "-", "*"].includes(operator)) return true;
  if (!isNumber(right) || right.value === 0) return false;
  if (operator === "**")
    return left.kind === "int" && right.kind === "int" && Number.isSafeInteger(left.value ** right.value);
  return ["/", "//", "%"].includes(operator);
}

/** What the code of `dictionary-code.ts` can call with a `defaultdict`. */
export const defaultDictCalls: Readonly<Record<string, InternalCall>> = {
  _made: (body, [dict]) => {
    const { value } = (dict as DictValue).type;
    const constants = makerOf(body, dict as DictValue)[0] as ListValue;
    const held = (): PythonValue => elementAt(body, constants, i32(body, 0));
    return body.choose(
      value,
      body.builder.emitVecLenI32(constants.id),
      () => held().id,
      () => (emptyOf(body, value) ?? held()).id,
    );
  },
  _shown: (body, [dict]) => makerOf(body, dict as DictValue)[1]!,
  _class_name: (body, [dict]) => {
    const { value } = (dict as DictValue).type;
    return textConstant(body, isDict(value) && value.name === "Counter" ? "collections.Counter" : fullNameOf(value));
  },
};
