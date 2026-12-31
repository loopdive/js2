// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Dictionaries: what their types are and how they are made. What they do is Python code (`dictionary-code.ts`). */
import type { IrValueId } from "../../ir/core/nodes.js";
import type { IrType } from "../../ir/core/types.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { elementsIn, isLongTupleValue } from "./long-tuples.js";
import type { PythonModule } from "./module.js";
import { itemAt, newList } from "./lists.js";
import { refuse } from "./diagnostics.js";
import { floatConstant, intConstant, numberOf } from "./numbers.js";
import type { IteratorValue } from "./iterators.js";
import { DICTIONARIES_MODULE, internalCalls, SETS_MODULE } from "./library.js";
import { isInstance } from "./classes.js";
import { type InstanceValue, readField } from "./instances.js";
import { isOptionalValue, mapped } from "./optionals.js";
import { hashOfInteger } from "./objects/integers.js";
import { eachArm, heldBy, isUnionValue } from "./unions.js";
import type { CollectionType } from "./collection-type.js";
import type { Node } from "./syntax.js";
import { elementsOf, isTupleValue, newTuple, type TupleType } from "./tuples.js";
import {
  canBeKey,
  I32,
  INTEGER,
  keyOf,
  listOf,
  type ListType,
  ReferenceType,
  unique,
  type ValueType,
} from "./types.js";

const keyOfDict = (key: ValueType, value: ValueType): string => `dict[${keyOf(key)}, ${keyOf(value)}]`;

export class DictType extends ReferenceType {
  private readonly views = new Map<ViewKind, ViewType>();

  constructor(
    readonly keyType: ValueType,
    readonly value: ValueType,
    /** The struct with the parts. */
    readonly parts: TupleType,
    private readonly item: TupleType,
  ) {
    super();
  }

  get irType(): IrType {
    return this.parts.irType;
  }

  override get inside(): readonly ValueType[] {
    return [this.keyType, this.value];
  }

  override containing(module: PythonModule, [key, value]: readonly ValueType[], at: Node): DictType {
    return module.dictOf(key!, value!, at);
  }

  override get key(): string {
    return keyOfDict(this.keyType, this.value);
  }

  override toString(): string {
    return `dict[${this.keyType}, ${this.value}]`;
  }

  view(kind: ViewKind): ViewType {
    const element = { keys: this.keyType, values: this.value, items: this.item }[kind];
    const found = this.views.get(kind) ?? new ViewType(this, kind, element);
    this.views.set(kind, found);
    return found;
  }
}

export type ViewKind = "keys" | "values" | "items";

/** What `d.keys()`, `d.values()` and `d.items()` return: the dictionary under another type. */
export class ViewType extends ReferenceType {
  constructor(
    readonly of: DictType,
    readonly kind: ViewKind,
    readonly element: ValueType,
  ) {
    super();
  }

  get irType(): IrType {
    return this.of.irType;
  }

  override get key(): string {
    return `dict_${this.kind}[${this.of.key}]`;
  }

  override toString(): string {
    return `dict_${this.kind}`;
  }
}

export type DictValue = PythonValue & { readonly type: DictType };
export const isDict = (type: ValueType): type is DictType => type instanceof DictType;
export const isDictValue = (value: PythonValue): value is DictValue => isDict(value.type);
export const isView = (type: ValueType): type is ViewType => type instanceof ViewType;

/** The dictionary types of a program, each of which exists once. */
export class DictTypes {
  private readonly known = new Map<string, DictType>();

  constructor(private readonly tupleOf: (elements: readonly ValueType[]) => TupleType) {}

  of(key: ValueType, value: ValueType, at: Node): DictType {
    if (!canBeKey(key)) refuse(`${key} as the type of a key is not supported`, at);
    return unique(this.known, keyOfDict(key, value), () => {
      const numbers = listOf("int");
      const parts = this.tupleOf([listOf(key), listOf(value), numbers, numbers, numbers]);
      return new DictType(key, value, parts, this.tupleOf([key, value]));
    });
  }
}

/** The number of entries of a dictionary or a collection, as an `i32`: the first number of the last part. */
export function sizeOf(body: PythonBody, { parts }: DictType | CollectionType, id: IrValueId): IrValueId {
  const { builder } = body;
  const state = elementsOf(body, { type: parts, id })(parts.elements.length - 1) as ListValue;
  const count = itemAt(body, state, builder.emitConst({ kind: "i32", value: 0 }, I32));
  return builder.emitUnary("i32.trunc_sat_f64_s", count.id, I32);
}

/** `given` as a key of `dict`. */
export function keyFor(body: PythonBody, { type }: DictValue, given: PythonValue, at: Node): PythonValue {
  const key = heldBy(body, type, 0, given);
  return key.type === type.keyType ? key : refuse(`the keys of a ${type} are not of type ${key.type}`, at);
}

/** Call the function `name` of `dictionary-code.ts`. */
const runDict = (body: PythonBody, name: string, args: readonly PythonValue[], at: Node): PythonValue | undefined =>
  body.callLibrary(DICTIONARIES_MODULE, name, args, at);

/** The same for one that returns a value. */
export const askDict = (body: PythonBody, name: string, args: readonly PythonValue[], at: Node): PythonValue =>
  runDict(body, name, args, at)!;

/** The struct with the lists `parts`, which start with these numbers. */
export function newParts(body: PythonBody, parts: TupleType, numbers: readonly (readonly number[])[]): IrValueId {
  const lists = parts.elements.map((list, index) =>
    newList(
      body,
      list as ListType,
      numbers[index]!.map((value) => ({ type: "int", id: floatConstant(body, value) })),
    ),
  );
  return newTuple(body, lists).id;
}

export const newDict = (body: PythonBody, type: DictType): DictValue => ({
  type,
  id: newParts(body, type.parts, [[], [], [], [], [0, 0]]),
});

export function setItem(body: PythonBody, dict: DictValue, key: PythonValue, value: PythonValue, at: Node): void {
  const { type } = dict;
  const held = heldBy(body, type, 1, value);
  if (held.type !== type.value) refuse(`a ${type} cannot hold a value of type ${value.type}`, at);
  runDict(body, "_set", [dict, keyFor(body, dict, key, at), held], at);
}

export function removeItem(body: PythonBody, dict: DictValue, key: PythonValue, at: Node): void {
  runDict(body, "_delete", [dict, keyFor(body, dict, key, at)], at);
}

/** An iterator over the keys of a dictionary or over what a view of one shows; undefined for any other value. */
export function dictIterator(
  body: PythonBody,
  value: PythonValue,
  at: Node,
  step: 1 | -1 = 1,
): IteratorValue | undefined {
  const { type, id } = value;
  const view = isDict(type) ? type.view("keys") : type;
  if (!isView(view)) return undefined;
  return askDict(body, `_${view.kind}`, [{ type: view.of, id }, intConstant(body, step)], at) as IteratorValue;
}

/** What only the code of `dictionary-code.ts` can call. */
export const internalDictCall = internalCalls(DICTIONARIES_MODULE, {
  _parts: (_, [dict]) => ({ type: (dict as DictValue).type.parts, id: dict!.id }),
  _empty_like: (body, [dict]) => newDict(body, (dict as DictValue).type),
  _hash: (body, [key], at) => hashOf(body, key!, at),
  _hash_fields: (body, [instance], at) => hashOfFields(body, instance as InstanceValue, at),
});

function hashOfFields(body: PythonBody, instance: InstanceValue, at: Node): PythonValue {
  const names = instance.type.definition.data!.hashed!;
  const hashes = names.map((name) => hashOf(body, readField(body, instance, name, at), at));
  return hashes.reduce((left, right) => body.callPrelude("_mixed", left, right), intConstant(body, 0));
}

/** Equal values have the same one, also those of two types. */
export function hashOf(body: PythonBody, key: PythonValue, at: Node): PythonValue {
  if (isTupleValue(key)) {
    const element = elementsOf(body, key);
    const hashes = key.type.elements.map((_, index) => hashOf(body, element(index), at));
    return hashes.reduce((left, right) => body.callPrelude("_mixed", left, right));
  }
  if (isLongTupleValue(key)) return body.callLibrary(DICTIONARIES_MODULE, "_hash_of_each", [elementsIn(key)], at)!;
  if (isOptionalValue(key))
    return mapped(
      body,
      key,
      "int",
      (inside) => hashOf(body, inside, at).id,
      () => intConstant(body, 0).id,
    );
  if (isUnionValue(key)) return eachArm(body, key, "int", (inside) => hashOf(body, inside, at).id);
  if (key.type === INTEGER) return hashOfInteger(body, key, (short) => hashOf(body, short, at));
  if (key.type === "str") return body.callPrelude("_text_hash", key);
  if (key.type === "float") return body.callPrelude("_number_hash", key);
  if (isInstance(key.type)) return body.callLibrary(DICTIONARIES_MODULE, "_hash_of_instance", [key], at)!;
  // What is left has the type frozenset.
  if (key.type !== "int" && key.type !== "bool") return body.callLibrary(SETS_MODULE, "_hash_of_all", [key], at)!;
  return body.callPrelude("_int_hash", { type: "int", id: numberOf(body, key).id });
}
