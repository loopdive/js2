// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `set` and `frozenset`: what their types are and how they are made. What they do is Python code (`set-code.ts`). */
import type { IrType } from "../../ir/core/types.js";
import type { PythonBody, PythonValue } from "./body.js";
import type { PythonModule } from "./module.js";
import { truthConstant } from "./constants.js";
import { hashOf, newParts } from "./dictionaries.js";
import { refuse } from "./diagnostics.js";
import type { IteratorValue } from "./iterators.js";
import { internalCalls, SETS_MODULE } from "./library.js";
import type { ArithmeticOperator, Node } from "./syntax.js";
import type { TupleType } from "./tuples.js";
import { canBeKey, INTEGER, irTypeOf, keyOf, listOf, ReferenceType, unique, type ValueType } from "./types.js";
import { hashOfInteger } from "./objects/integers.js";
import { eachArm, heldBy, isUnionValue } from "./unions.js";

export type SetName = "set" | "frozenset";
export const isSetName = (name: string): name is SetName => name === "set" || name === "frozenset";

export class SetType extends ReferenceType {
  constructor(
    readonly name: SetName,
    readonly element: ValueType,
    /** The struct with the parts. */
    readonly parts: TupleType,
  ) {
    super();
  }

  get irType(): IrType {
    return this.parts.irType;
  }

  override get canBeKey(): boolean {
    return this.name === "frozenset";
  }

  override get inside(): readonly ValueType[] {
    return [this.element];
  }

  override containing(module: PythonModule, [element]: readonly ValueType[], at: Node): SetType {
    return module.setOf(this.name, element!, at);
  }

  override get key(): string {
    return `${this.name}[${keyOf(this.element)}]`;
  }

  override toString(): string {
    return `${this.name}[${this.element}]`;
  }
}

export type SetValue = PythonValue & { readonly type: SetType };
export const isSet = (type: ValueType): type is SetType => type instanceof SetType;
export const isSetValue = (value: PythonValue): value is SetValue => isSet(value.type);

/** The set types of a program, each of which exists once. */
export class SetTypes {
  private readonly known = new Map<string, SetType>();

  constructor(private readonly tupleOf: (elements: readonly ValueType[]) => TupleType) {}

  of(name: SetName, element: ValueType, at: Node): SetType {
    if (!canBeKey(element)) refuse(`${element} as the type of an element of a ${name} is not supported`, at);
    return unique(this.known, `${name}[${keyOf(element)}]`, () => {
      const numbers = listOf("int");
      return new SetType(name, element, this.tupleOf([listOf(element), numbers, numbers, numbers]));
    });
  }
}

/** Call the function `name` of `set-code.ts`; undefined if it returns nothing. */
export const runSet = (
  body: PythonBody,
  name: string,
  args: readonly PythonValue[],
  at: Node,
): PythonValue | undefined => body.callLibrary(SETS_MODULE, name, args, at);

/** The same for one that returns a value. */
export const askSet = (body: PythonBody, name: string, args: readonly PythonValue[], at: Node): PythonValue =>
  runSet(body, name, args, at)!;

export const newSet = (body: PythonBody, type: SetType): SetValue => ({
  type,
  id: newParts(body, type.parts, [[], [], Array(8).fill(0), [0, 0, 0]]),
});

/** An iterator over a set; undefined for any other value. */
export const setIterator = (body: PythonBody, value: PythonValue, at: Node): IteratorValue | undefined =>
  isSetValue(value) ? (askSet(body, "_iterate", [value], at) as IteratorValue) : undefined;

/** The functions of `set-code.ts` for the operators, and for those that change the set on their left. */
const OPERATORS: Readonly<Partial<Record<ArithmeticOperator, readonly [name: string, inPlace: string]>>> = {
  "|": ["_union", "update"],
  "&": ["_intersection", ""],
  "-": ["_difference", "difference_update"],
  "^": ["symmetric_difference", "symmetric_difference_update"],
};

/** `left operator right`; undefined for other values than two sets and for other operators. */
export function ofSets(
  body: PythonBody,
  operator: ArithmeticOperator,
  left: PythonValue,
  right: PythonValue,
  at: Node,
): PythonValue | undefined {
  const [name] = (isSetValue(left) && isSetValue(right) && OPERATORS[operator]) || [];
  return name ? askSet(body, name, [left, right], at) : undefined;
}

/** `left operator= right`, which changes the set `left`; false for what does not. */
export function changesSet(
  body: PythonBody,
  operator: ArithmeticOperator,
  left: PythonValue,
  right: PythonValue,
  at: Node,
): boolean {
  if (!isSetValue(left) || left.type.name === "frozenset" || !isSetValue(right)) return false;
  const [name, inPlace] = OPERATORS[operator] ?? [];
  if (!name) return false;
  if (inPlace) runSet(body, inPlace, [left, right], at);
  else runSet(body, "_become", [left, askSet(body, name, [left, right], at)], at);
  return true;
}

/** `given` as an element of `set`. */
export function elementFor(body: PythonBody, { type }: SetValue, given: PythonValue, at: Node): PythonValue {
  const element = heldBy(body, type, 0, given);
  return element.type === type.element ? element : refuse(`a ${type} cannot hold a value of type ${element.type}`, at);
}

/** What only the code of `set-code.ts` can call. */
export const internalSetCall = internalCalls(SETS_MODULE, {
  _parts: (_, [set]) => ({ type: (set as SetValue).type.parts, id: set!.id }),
  _empty_like: (body, [set]) => newSet(body, (set as SetValue).type),
  _fit: (body, [set, element], at) => elementFor(body, set as SetValue, element!, at),
  _hash: (body, [element], at) => hashInSet(body, element!, at),
  _is: (body, [left, right]) =>
    isSet(right!.type) && (left as SetValue).type.parts === right!.type.parts
      ? { type: "bool", id: body.builder.emitBinary("ref.eq", left!.id, right!.id, irTypeOf("bool")) }
      : truthConstant(body, false),
});

/** The hash that CPython has too for a number without a fraction, since it decides about the order. */
function hashInSet(body: PythonBody, element: PythonValue, at: Node): PythonValue {
  const { type } = element;
  if (isUnionValue(element)) return eachArm(body, element, "int", (inside) => hashInSet(body, inside, at).id);
  if (type === INTEGER) return hashOfInteger(body, element, (short) => hashInSet(body, short, at));
  if (type === "int") return body.callPrelude("_int_hash_in_set", element);
  if (type === "float") return body.callPrelude("_number_hash_in_set", element);
  if (type === "bool")
    return { type: "int", id: body.builder.emitUnary("f64.convert_i32_s", element.id, irTypeOf("int")) };
  return canBeKey(type) ? hashOf(body, element, at) : refuse(`a value of type ${type} has no hash here`, at);
}
