// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Lists and dictionaries as the program writes them out, whose values can be of several types. */
import { commonType } from "./common-types.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { isInstance } from "./classes.js";
import { type DictName, isDict, isPlainDict, newDict, setItem } from "./dictionaries.js";
import { isDeque } from "./deques.js";
import { refuse } from "./diagnostics.js";
import { COLLECTIONS_MODULE } from "./library.js";
import { functionOfLibrary } from "./library-calls.js";
import { newList } from "./lists.js";
import { emptyDictType, emptyListType } from "./empty-literals.js";
import { lengthened } from "./open-types.js";
import { isOptional, NONE, nothingOf, withoutNothing } from "./optionals.js";
import type { GenericFunction } from "./generic.js";
import { isSet, isSetName, type SetName } from "./sets.js";
import { elementsOf, type TupleValue } from "./tuples.js";
import type { Expression, ExpressionOf, Node } from "./syntax.js";
import { isList, listOf, type ValueType } from "./types.js";
import { adapted, isAny, isUnion } from "./unions.js";

/** What engines let one instruction take off the stack. */
export const MAX_ELEMENTS = 10_000;

/** The expressions that can need a type from the context. */
const LITERALS: ReadonlySet<Expression["kind"]> = new Set(["list", "dict", "set", "tuple", "none"]);
export const isLiteral = (body: PythonBody, expression: Expression): boolean =>
  LITERALS.has(expression.kind) || emptyCallOf(body, expression) !== undefined;

/** The classes of containers that a program calls by their names, not by a literal. */
export type ClassName = SetName | DictName | "deque";

/** The class of containers that `callee` names. */
export function classNamed(body: PythonBody, callee: Expression): ClassName | undefined {
  if (callee.kind === "attribute") return ofCollections(functionOfLibrary(body, callee));
  if (callee.kind !== "name" || body.isVariable(callee.name)) return undefined;
  const { name } = callee;
  if (isSetName(name) || name === "dict") return body.isOwnName(name) ? undefined : name;
  return ofCollections(body.module.generic(name));
}

const ofCollections = (generic: GenericFunction | undefined): ClassName | undefined =>
  generic?.module.name === COLLECTIONS_MODULE ? (generic.definition.name as ClassName) : undefined;

/** The class that a call makes an empty value of, such as `set()`, `deque(maxlen=n)` or `defaultdict(list)`. */
export function emptyCallOf(body: PythonBody, expression: Expression): ClassName | undefined {
  if (expression.kind !== "call") return undefined;
  const { callee, args, keywords } = expression;
  const name = classNamed(body, callee);
  if (args.length > (name === "defaultdict" ? 1 : 0)) return undefined;
  return keywords.every(({ name: keyword }) => name === "deque" && keyword === "maxlen") ? name : undefined;
}

export const isEmpty = (body: PythonBody, expression: Expression): boolean =>
  (expression.kind === "list" && !expression.elements.length) ||
  (expression.kind === "dict" && !expression.entries.length) ||
  emptyCallOf(body, expression) !== undefined;

/** The types of what makes a literal of a kind or a call of a class. */
const KINDS: Readonly<Partial<Record<string, (type: ValueType) => boolean>>> = {
  list: isList,
  dict: isPlainDict,
  defaultdict: (type) => isDict(type) && type.name === "defaultdict",
  Counter: (type) => isDict(type) && type.name === "Counter",
  set: isSet,
  frozenset: isSet,
  deque: isDeque,
};

/** The type that `expression` can have by itself in a place of the type `type`; undefined if it can be one of several. */
export function typeWithin(body: PythonBody, expression: Expression, type: ValueType): ValueType | undefined {
  if (isOptional(type)) return typeWithin(body, expression, type.element);
  if (!isUnion(type)) return type;
  const isWanted = KINDS[emptyCallOf(body, expression) ?? expression.kind];
  const [wanted, ...others] = isWanted ? type.arms.filter(isWanted) : [];
  return others.length && !isEmpty(body, expression) ? undefined : wanted;
}

/** The type of what `lower` gives, whose code is thrown away. */
export const typeBy = ({ builder, ownership }: PythonBody, lower: () => PythonValue): ValueType =>
  builder.dryRun(() => ownership.within(lower).type);

/** The type for two values, one of which is None or empty, so that the other one says which it is; undefined for others. */
export function typeOfOther(
  body: PythonBody,
  first: Expression,
  second: Expression,
  lower: (value: Expression) => PythonValue,
): ValueType | undefined {
  const isNone = (value: Expression): boolean => nothingOf(body, value) === NONE;
  const isOpen = (value: Expression): boolean => isNone(value) || isEmpty(body, value);
  const [open, other] = isOpen(first) ? [first, second] : [second, first];
  if (!isOpen(open) || isNone(other)) return undefined;
  const type = typeBy(body, () => lower(other));
  return !isNone(open) || isInstance(type) || isOptional(type) ? type : body.module.optionalOf(type);
}

/** The one type for all lists and dictionaries that the program writes next to each other, whose elements can differ. */
function sharedType(body: PythonBody, expressions: readonly Expression[]): ValueType | undefined {
  const nested = expressions.filter((each) => (each.kind === "list" || each.kind === "dict") && !isEmpty(body, each));
  return nested.length > 1
    ? merged(
        body,
        nested.map((each) => typeBy(body, () => body.value(each))),
        nested[0]!,
      )
    : undefined;
}

function merged(body: PythonBody, types: readonly ValueType[], at: Node): ValueType {
  const inside = types.map(withoutNothing);
  const arms = inside.flatMap((type) => (isUnion(type) && !isAny(type) ? type.arms : [type]));
  const [lists, dicts] = [arms.filter(isList), arms.filter(isPlainDict)];
  const others = arms.filter((type) => !isList(type) && !isPlainDict(type));
  const of = (parts: readonly ValueType[]): ValueType => merged(body, parts, at);
  if (lists.length) others.push(listOf(of(lists.map(({ element }) => element))));
  if (dicts.length)
    others.push(body.module.dictOf(of(dicts.map(({ keyType }) => keyType)), of(dicts.map(({ value }) => value)), at));
  return commonType(body.module, others, types.some(isOptional))!;
}

/** The elements of `tuple` in a list. */
export function listOfTuple(body: PythonBody, tuple: TupleValue, at: Node): ListValue {
  const { elements } = tuple.type;
  const type = commonType(body.module, elements, false)!;
  const element = elementsOf(body, tuple);
  const values = elements.map((_, index) => heldAs(body, element(index), type, at));
  return newList(body, listOf(type), values);
}

/** `value`, which stands beside others, in the type for all of them. */
function heldAs(body: PythonBody, value: PythonValue, type: ValueType, at: Node): PythonValue {
  const held = adapted(body, value, type);
  if (held.type === type) return held;
  return refuse(`a value of type ${held.type} beside those of type ${type} is not supported`, at);
}

/** Values that the program writes next to each other, which get one type once all are evaluated. */
class Alike {
  /** Undefined for None and empty literals: the others say of which type these are. */
  private readonly given: (PythonValue | undefined)[] = [];
  /** What a literal among them gets its type from. */
  private hint: ValueType | undefined;

  constructor(
    private readonly body: PythonBody,
    private readonly expressions: readonly Expression[],
    private readonly expected: ValueType | undefined,
  ) {
    if (!expected) this.hint = sharedType(body, expressions);
  }

  /** Evaluate the next one. */
  next(): void {
    const { expected } = this;
    const expression = this.expressions[this.given.length]!;
    const isOpen = !expected && (expression.kind === "none" || isEmpty(this.body, expression));
    const value = isOpen
      ? undefined
      : this.body.value(expression, expected ?? (isLiteral(this.body, expression) ? this.hint : undefined));
    this.given.push(value);
    this.hint ??= value?.type;
  }

  /** The type is `expected` if each value is of it. */
  settle(): { readonly type: ValueType; readonly values: readonly PythonValue[] } {
    const { body, expressions, given } = this;
    const { module } = body;
    const types = given.flatMap((value) => value?.type ?? []);
    const isOpen = (kind: Expression["kind"]): boolean =>
      expressions.some((expression, index) => !given[index] && expression.kind === kind);
    if (isOpen("list") && !types.some(isList)) types.push(listOf(module.any));
    if (isOpen("dict") && !types.some(isPlainDict)) types.push(module.dictOf("str", module.any, expressions[0]!));
    const type = commonType(body.module, types, isOpen("none")) ?? module.any;
    const values = expressions.map((expression, index) => {
      const value = given[index] ?? body.value(expression, type);
      return heldAs(body, value, type, expression);
    });
    return { type, values };
  }
}

/** The values of `expressions` in one type for all of them, `expected` if each is of it. */
export function alike(
  body: PythonBody,
  expressions: readonly Expression[],
  expected: ValueType | undefined,
): ReturnType<Alike["settle"]> {
  const all = new Alike(body, expressions, expected);
  expressions.forEach(() => all.next());
  return all.settle();
}

export function lowerList(body: PythonBody, at: ExpressionOf<"list">, expected?: ValueType): PythonValue {
  const { elements } = at;
  if (elements.length > MAX_ELEMENTS) refuse(`a list of more than ${MAX_ELEMENTS} elements is not supported`, at);
  const wanted = expected && isList(expected) ? expected : undefined;
  if (!elements.length) return newList(body, wanted ?? emptyListType(body, at), []);
  const { type, values } = alike(body, elements, wanted?.element);
  const list = wanted?.element === type ? wanted : lengthened(body.module, listOf(type), at);
  return newList(
    body,
    list,
    values.map((value) => adapted(body, value, list.element)),
  );
}

export function lowerDict(body: PythonBody, at: ExpressionOf<"dict">, expected?: ValueType): PythonValue {
  const { entries } = at;
  const wanted = expected && isPlainDict(expected) ? expected : undefined;
  if (!entries.length) return newDict(body, wanted ?? emptyDictType(body, at));
  const names = entries.map(({ key, value }) => key ?? refuse("'**' in a dictionary is not supported", value));
  const contents = entries.map(({ value }) => value);
  const [keys, values] = [new Alike(body, names, wanted?.keyType), new Alike(body, contents, wanted?.value)];
  for (const _ of entries) for (const each of [keys, values]) each.next();
  const [ofKeys, ofValues] = [keys.settle(), values.settle()];
  const type = body.module.dictOf(ofKeys.type, ofValues.type, at);
  const dict = newDict(body, type === wanted ? wanted : lengthened(body.module, type, at));
  ofKeys.values.forEach((key, index) => setItem(body, dict, key, ofValues.values[index]!, at));
  return dict;
}
