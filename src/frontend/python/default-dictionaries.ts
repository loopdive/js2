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
import { derived } from "./derived.js";
import { refuse } from "./diagnostics.js";
import { type DictType, type DictValue, isDict, makerOf, newDict } from "./dictionaries.js";
import { emptyTypeOf } from "./empty-literals.js";
import { newList } from "./lists.js";
import type { InternalCall } from "./library.js";
import { floatConstant, intConstant } from "./numbers.js";
import { i32 } from "./objects/runtime.js";
import { isOptional } from "./optionals.js";
import { isSet, newSet } from "./sets.js";
import type { Expression, Node } from "./syntax.js";
import { nameOf } from "./type-names.js";
import { isInt, isList, listOf, type ValueType } from "./types.js";
import { adapted, isUnion } from "./unions.js";

/** How a `defaultdict` shows what makes its values. */
const Shown = { none: 0, class: 1, lambda: 2 } as const;

/** What the classes make that are no containers. */
const SCALARS: Readonly<Record<string, (at: Node) => Expression>> = {
  int: ({ position }) => ({ kind: "int", value: 0, position }),
  float: ({ position }) => ({ kind: "float", value: 0, position }),
  str: ({ position }) => ({ kind: "str", value: "", position }),
  bool: ({ position }) => ({ kind: "bool", value: false, position }),
};

/** What the program writes to make a missing value. */
interface Factory {
  readonly shown: number;
  /** Undefined for None, which makes nothing. */
  readonly made: Expression | undefined;
}

function factoryOf(body: PythonBody, at: Expression | undefined): Factory {
  if (!at || at.kind === "none") return { shown: Shown.none, made: undefined };
  if (at.kind === "lambda" && !at.parameters.length) return { shown: Shown.lambda, made: at.body };
  const { position } = at;
  const isOwn = at.kind === "name" && body.isOwnName(at.name);
  if (at.kind === "name" && !isOwn) {
    if (Object.hasOwn(SCALARS, at.name)) return { shown: Shown.class, made: derived(at, SCALARS[at.name]!) };
    if (at.name === "list")
      return { shown: Shown.class, made: derived(at, (): Expression => ({ kind: "list", elements: [], position })) };
  }
  const named = classNamed(body, at);
  if (!named || named === "defaultdict")
    return refuse("the factory of a defaultdict has to be a class of Python such as list, or a lambda", at);
  const call = (callee: Expression): Expression => ({ kind: "call", callee, args: [], keywords: [], position });
  return { shown: Shown.class, made: derived(at, call) };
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
  const value = wanted?.value ?? (made && typeBy(body, () => body.value(made)));
  if (!value)
    return refuse("a defaultdict without a factory needs a type: name: defaultdict[str, int] = defaultdict()", at);
  const type = wanted ?? emptyTypeOf(body, "defaultdict", value, at);
  if (!made) return newDict(body, type, makerWith(body, type, [], shown));
  const isHeld = isFixed(body, made);
  if (!isHeld && !isEmptyValue(body, made))
    refuse("what the factory of a defaultdict makes has to be a constant or empty", made);
  const first = typeBy(body, () => body.value(made, type.value));
  // The empty value and the name of the class come from the type of the values, which says only one here.
  const isClear = (isHeld && shown === Shown.lambda) || !(isOptional(type.value) || isUnion(type.value));
  if (first !== type.value || !isClear) refuse(`the factory of a ${type} makes a value of type ${first}`, made);
  return newDict(body, type, makerWith(body, type, isHeld ? [body.value(made, type.value)] : [], shown));
}

/** Whether `made` is the same value each time: a constant, `float("inf")` or `math.inf`. */
function isFixed(body: PythonBody, made: Expression): boolean {
  if (made.kind === "negate") return isFixed(body, made.operand);
  if (made.kind === "attribute") return body.libraryNamed(made.object) !== undefined;
  if (made.kind !== "call") return isConstant(made);
  const { callee, args } = made;
  return callee.kind === "name" && callee.name === "float" && !body.isOwnName("float") && args.every(isConstant);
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
    const isOfCollections = isDeque(value) || (isDict(value) && value.name !== "dict");
    return textConstant(body, `${isOfCollections ? "collections." : ""}${nameOf(value)}`);
  },
};
