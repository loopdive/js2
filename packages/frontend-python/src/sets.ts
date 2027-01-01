// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `set` and `frozenset`: what their types are and how they are made. What they do is Python code (`set-code.ts`). */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { PythonBody, PythonValue } from "./body.js";
import { CollectionType, collectionCalls, type CollectionValue } from "./collection-type.js";
import type { PythonModule } from "./module.js";
import { plainOrNone } from "./mixed-members.js";
import { hashOf, hashOfNone, hashOfOptional, newParts } from "./dictionaries.js";
import { type InstanceValue, isInstanceValue, mappedInstance } from "./instances.js";
import { isOptionalValue } from "./optionals.js";
import { refuse } from "./diagnostics.js";
import type { IteratorValue } from "./iterators.js";
import { internalCalls, SETS_MODULE } from "./library.js";
import { callsTo } from "./library-calls.js";
import type { ArithmeticOperator, Node } from "./syntax.js";
import type { TupleType } from "./tuples.js";
import { canBeKey, INTEGER, irTypeOf, keyOf, listOf, unique, type ValueType } from "./types.js";
import { hashOfInteger } from "./objects/integers.js";
import { eachArm, isUnionValue } from "./unions.js";

export type SetName = "set" | "frozenset";
export const isSetName = (name: string): name is SetName => name === "set" || name === "frozenset";

export class SetType extends CollectionType {
  declare readonly name: SetName;

  override get canBeKey(): boolean {
    return this.name === "frozenset";
  }

  override containing(module: PythonModule, [element]: readonly ValueType[], at: Node): SetType {
    return module.setOf(this.name, element!, at);
  }
}

export type SetValue = CollectionValue<SetType>;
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

export const { run: runSet, ask: askSet } = callsTo(SETS_MODULE);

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

/** What only the code of `set-code.ts` can call. */
export const internalSetCall = internalCalls(SETS_MODULE, {
  ...collectionCalls(newSet),
  _hash: (body, [element], at) => hashInSet(body, element!, at),
});

/** The hash that CPython has too for a number without a fraction, since it decides about the order. */
export function hashInSet(body: PythonBody, given: PythonValue, at: Node): PythonValue {
  const element = plainOrNone(body, given);
  const { type } = element;
  if (isUnionValue(element)) return eachArm(body, element, "int", (inside) => hashInSet(body, inside, at).id);
  if (isOptionalValue(element)) return hashOfOptional(body, element, (inside) => hashInSet(body, inside, at));
  if (type === INTEGER) return hashOfInteger(body, element, (short) => hashInSet(body, short, at));
  if (type === "int") return body.callPrelude("_int_hash_in_set", element);
  if (type === "float") return body.callPrelude("_number_hash_in_set", element);
  if (type === "bool")
    return { type: "int", id: body.builder.emitUnary("f64.convert_i32_s", element.id, irTypeOf("int")) };
  const own = isInstanceValue(element) && element.type.special("__hash__");
  // Its order in a set is that of the number.
  if (own) {
    const inside = (one: InstanceValue): IrValueId => hashInSet(body, body.call(own, [one], at)!, at).id;
    return mappedInstance(body, element, "int", inside, () => hashOfNone(body).id);
  }
  return canBeKey(type) ? hashOf(body, element, at) : refuse(`a value of type ${type} has no hash here`, at);
}
