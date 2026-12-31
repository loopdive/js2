// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Dictionaries: what their types are and how they are made. What they do is Python code (`dictionary-code.ts`). */
import { askedPlainly } from "./mixed-members.js";
import type { IrValueId } from "../../ir/core/nodes.js";
import type { IrType } from "../../ir/core/types.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { elementsIn, isLongTupleValue } from "./long-tuples.js";
import type { PythonModule } from "./module.js";
import { itemAt, newList } from "./lists.js";
import { refuse } from "./diagnostics.js";
import { floatConstant, intConstant, numberOf } from "./numbers.js";
import type { IteratorValue } from "./iterators.js";
import { DICTIONARIES_MODULE, type InternalCall, SETS_MODULE } from "./library.js";
import { callsTo } from "./library-calls.js";
import { isInstance } from "./classes.js";
import { type InstanceValue, readField } from "./instances.js";
import { isOptionalValue, mapped, type OptionalValue } from "./optionals.js";
import { hashOfInteger } from "./objects/integers.js";
import { eachArm, heldBy, isUnionValue } from "./unions.js";
import type { CollectionType } from "./collection-type.js";
import type { Node } from "./syntax.js";
import { elementsOf, isTupleValue, newTuple, type TupleType, type TupleValue } from "./tuples.js";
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

/** The classes whose instances are dictionaries. */
export type DictName = "dict" | "defaultdict" | "Counter";

const keyOfDict = (name: DictName, key: ValueType, value: ValueType): string =>
  `${name}[${keyOf(key)}, ${keyOf(value)}]`;

export class DictType extends ReferenceType {
  private readonly views = new Map<ViewKind, ViewType>();

  constructor(
    readonly name: DictName,
    readonly keyType: ValueType,
    readonly value: ValueType,
    /** The struct with the parts. */
    readonly parts: TupleType,
    private readonly item: TupleType,
    /** The struct of a `defaultdict`: the one with the parts, and what makes a missing value (`default-dictionaries.ts`). */
    readonly holder: TupleType | undefined,
  ) {
    super();
  }

  get irType(): IrType {
    return (this.holder ?? this.parts).irType;
  }

  override get inside(): readonly ValueType[] {
    return [this.keyType, this.value];
  }

  override containing(module: PythonModule, [key, value]: readonly ValueType[], at: Node): DictType {
    return module.dictOf(key!, value!, at, this.name);
  }

  override get key(): string {
    return keyOfDict(this.name, this.keyType, this.value);
  }

  override toString(): string {
    return this.name === "Counter" ? `Counter[${this.keyType}]` : `${this.name}[${this.keyType}, ${this.value}]`;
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
/** Whether `type` is that of a dictionary that a literal makes. */
export const isPlainDict = (type: ValueType): type is DictType => isDict(type) && type.name === "dict";
export const isView = (type: ValueType): type is ViewType => type instanceof ViewType;

/** The dictionary types of a program, each of which exists once. */
export class DictTypes {
  private readonly known = new Map<string, DictType>();

  constructor(private readonly tupleOf: (elements: readonly ValueType[]) => TupleType) {}

  of(name: DictName, key: ValueType, value: ValueType, at: Node): DictType {
    if (!canBeKey(key)) refuse(`${key} as the type of a key is not supported`, at);
    return unique(this.known, keyOfDict(name, key, value), () => {
      const numbers = listOf("int");
      const parts = this.tupleOf([listOf(key), listOf(value), numbers, numbers, numbers]);
      const holder = name === "defaultdict" ? this.tupleOf([parts, listOf(value), "int"]) : undefined;
      return new DictType(name, key, value, parts, this.tupleOf([key, value]), holder);
    });
  }
}

/** The struct with the parts of a dictionary or a collection of the type `type`. */
export function partsIn(body: PythonBody, type: DictType | CollectionType, id: IrValueId): TupleValue {
  const holder = type instanceof DictType ? type.holder : undefined;
  return { type: type.parts, id: holder ? elementsOf(body, { type: holder, id })(0).id : id };
}

/** The number of entries of a dictionary or a collection, as an `i32`: the first number of the last part. */
export function sizeOf(body: PythonBody, type: DictType | CollectionType, id: IrValueId): IrValueId {
  const { builder } = body;
  const { parts } = type;
  const state = elementsOf(body, partsIn(body, type, id))(parts.elements.length - 1) as ListValue;
  const count = itemAt(body, state, builder.emitConst({ kind: "i32", value: 0 }, I32));
  return builder.emitUnary("i32.trunc_sat_f64_s", count.id, I32);
}

/** `given` as a key of `dict`. */
export function keyFor(body: PythonBody, { type }: DictValue, given: PythonValue, at: Node): PythonValue {
  const key = heldBy(body, type, 0, given);
  return key.type === type.keyType ? key : refuse(`the keys of a ${type} are not of type ${key.type}`, at);
}

const { run: runDict, ask: askDict } = callsTo(DICTIONARIES_MODULE);
export { askDict, runDict };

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

/** A new dictionary. That of a `defaultdict` gets `maker`, the parts of its holder that say how to make a value. */
export function newDict(body: PythonBody, type: DictType, maker: readonly PythonValue[] = []): DictValue {
  const parts = { type: type.parts, id: newParts(body, type.parts, [[], [], [], [], [0, 0, 0]]) };
  return { type, id: type.holder ? newTuple(body, [parts, ...maker]).id : parts.id };
}

/** What makes the missing values of `dict`, for another one of its type. */
export function makerOf(body: PythonBody, { type: { holder }, id }: DictValue): readonly PythonValue[] {
  return holder ? [1, 2].map(elementsOf(body, { type: holder, id })) : [];
}

function valueFor(body: PythonBody, { type }: DictValue, given: PythonValue, at: Node): PythonValue {
  const value = heldBy(body, type, 1, given);
  return value.type === type.value ? value : refuse(`a ${type} cannot hold a value of type ${given.type}`, at);
}

export function setItem(body: PythonBody, dict: DictValue, key: PythonValue, value: PythonValue, at: Node): void {
  const held = valueFor(body, dict, value, at);
  runDict(body, "_set", [dict, keyFor(body, dict, key, at), held], at);
}

export function removeItem(body: PythonBody, dict: DictValue, key: PythonValue, at: Node): void {
  runDict(body, dict.type.name === "Counter" ? "_drop" : "_delete", [dict, keyFor(body, dict, key, at)], at);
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

/** The functions of `dictionary-code.ts` that differ between the classes. */
const READING: Readonly<Record<DictName, string>> = { dict: "_get", defaultdict: "_get_or_make", Counter: "_count_of" };
const SHOWING: Readonly<Record<DictName, string>> = {
  dict: "_text",
  defaultdict: "_default_text",
  Counter: "_counter_text",
};

/** `dict[key]` */
export const itemOf = (body: PythonBody, dict: DictValue, key: PythonValue, at: Node): PythonValue =>
  askDict(body, READING[dict.type.name], [dict, keyFor(body, dict, key, at)], at);

export const textOfDict = (body: PythonBody, dict: DictValue, at: Node): PythonValue =>
  askDict(body, SHOWING[dict.type.name], [dict], at);

/** Whether both have the same entries; a `Counter` has 0 for each key that another one has more. */
export const areSame = (body: PythonBody, left: DictValue, right: DictValue, at: Node): PythonValue =>
  askDict(
    body,
    [left, right].every(({ type }) => type.name === "Counter") ? "_same_counts" : "_equal",
    [left, right],
    at,
  );

/** What only the code of `dictionary-code.ts` can call with a dictionary of any class. */
export const dictCalls: Readonly<Record<string, InternalCall>> = {
  _parts: (body, [dict]) => partsIn(body, (dict as DictValue).type, dict!.id),
  _empty_like: (body, [dict]) => newDict(body, (dict as DictValue).type, makerOf(body, dict as DictValue)),
  _fit: (body, [dict, key], at) => keyFor(body, dict as DictValue, key!, at),
  _fit_value: (body, [dict, value], at) => valueFor(body, dict as DictValue, value!, at),
  _hash: (body, [key], at) => hashOf(body, key!, at),
  _hash_fields: (body, [instance], at) => hashOfFields(body, instance as InstanceValue, at),
};

function hashOfFields(body: PythonBody, instance: InstanceValue, at: Node): PythonValue {
  const names = instance.type.definition.data!.hashed!;
  const hashes = names.map((name) => hashOf(body, readField(body, instance, name, at), at));
  return hashes.reduce((left, right) => body.callPrelude("_mixed", left, right), intConstant(body, 0));
}

/** That of CPython since 3.12, where it shows in the order of a set. */
const HASH_OF_NONE = 0xfca86420;

export const hashOfOptional = (
  body: PythonBody,
  key: OptionalValue,
  hash: (inside: PythonValue) => PythonValue,
): PythonValue =>
  mapped(
    body,
    key,
    "int",
    (inside) => hash(inside).id,
    () => intConstant(body, HASH_OF_NONE).id,
  );

/** The member of an `IntEnum` or a `StrEnum` has the one of its value; undefined for other values. */
export function hashOfMember(
  body: PythonBody,
  key: PythonValue,
  hash: (inside: PythonValue) => PythonValue,
): PythonValue | undefined {
  const ofNone = (): IrValueId => intConstant(body, HASH_OF_NONE).id;
  const id = askedPlainly(body, key, (inside) => hash(inside).id, "int", ofNone);
  return id && { type: "int", id };
}

/** Equal values have the same one, also those of two types. */
export function hashOf(body: PythonBody, key: PythonValue, at: Node): PythonValue {
  if (isTupleValue(key)) {
    const element = elementsOf(body, key);
    const hashes = key.type.elements.map((_, index) => hashOf(body, element(index), at));
    return hashes.reduce((left, right) => body.callPrelude("_mixed", left, right));
  }
  if (isLongTupleValue(key)) return body.callLibrary(DICTIONARIES_MODULE, "_hash_of_each", [elementsIn(key)], at)!;
  if (isOptionalValue(key)) return hashOfOptional(body, key, (inside) => hashOf(body, inside, at));
  if (isUnionValue(key)) return eachArm(body, key, "int", (inside) => hashOf(body, inside, at).id);
  if (key.type === INTEGER) return hashOfInteger(body, key, (short) => hashOf(body, short, at));
  if (key.type === "str") return body.callPrelude("_text_hash", key);
  if (key.type === "float") return body.callPrelude("_number_hash", key);
  const ofMember = hashOfMember(body, key, (inside) => hashOf(body, inside, at));
  if (ofMember) return ofMember;
  if (isInstance(key.type)) return body.callLibrary(DICTIONARIES_MODULE, "_hash_of_instance", [key], at)!;
  // What is left has the type frozenset.
  if (key.type !== "int" && key.type !== "bool") return body.callLibrary(SETS_MODULE, "_hash_of_all", [key], at)!;
  return body.callPrelude("_int_hash", { type: "int", id: numberOf(body, key).id });
}
