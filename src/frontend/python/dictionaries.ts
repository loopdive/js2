// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Dictionaries: what their types are and how they are made. What they do is Python code (`dictionary-code.ts`). */
import type { IrValueId } from "../../ir/core/nodes.js";
import type { IrType } from "../../ir/core/types.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { itemAt, newList } from "./lists.js";
import { refuse } from "./diagnostics.js";
import { intConstant, numberOf } from "./numbers.js";
import type { IteratorValue } from "./iterators.js";
import { DICTIONARIES_MODULE } from "./library.js";
import { adapted, eachArm, isUnion, isUnionValue } from "./unions.js";
import type { ExpressionOf, Node } from "./syntax.js";
import { elementsOf, isTuple, isTupleValue, newTuple, type TupleType } from "./tuples.js";
import { F64, I32, isList, isScalar, keyOf, listOf, ReferenceType, unique, type ValueType } from "./types.js";

/** Which of the parts holds the number of entries (`dictionary-code.ts`). */
const STATE = 4;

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

function canBeKey(type: ValueType): boolean {
  if (isTuple(type)) return type.elements.every(canBeKey);
  if (isUnion(type)) return type.arms.every(canBeKey);
  return typeof type === "string" && isScalar(type);
}

/** The number of entries, as an `i32`. */
export function sizeOf(body: PythonBody, { type, id }: DictValue): IrValueId {
  const { builder } = body;
  const state = elementsOf(body, { type: type.parts, id })(STATE) as ListValue;
  const count = itemAt(body, state, builder.emitConst({ kind: "i32", value: 0 }, I32));
  return builder.emitUnary("i32.trunc_sat_f64_s", count.id, I32);
}

/** `given` as a key of `dict`. */
export function keyFor(body: PythonBody, { type }: DictValue, given: PythonValue, at: Node): PythonValue {
  const key = adapted(body, given, type.keyType);
  return key.type === type.keyType ? key : refuse(`the keys of a ${type} are not of type ${key.type}`, at);
}

/** Call the function `name` of `dictionary-code.ts`. */
const runDict = (body: PythonBody, name: string, args: readonly PythonValue[], at: Node): PythonValue | undefined =>
  body.callLibrary(DICTIONARIES_MODULE, name, args, at);

/** The same for one that returns a value. */
export const askDict = (body: PythonBody, name: string, args: readonly PythonValue[], at: Node): PythonValue =>
  runDict(body, name, args, at)!;

export function newDict(body: PythonBody, type: DictType): DictValue {
  const zero = { type: "int", id: body.builder.emitConst({ kind: "f64", value: 0 }, F64) } as const;
  const lists = type.parts.elements.map((list, index) => {
    if (!isList(list)) throw new Error("the parts of a dictionary are lists");
    return newList(body, list, index === STATE ? [zero, zero] : []);
  });
  return { type, id: newTuple(body, lists).id };
}

export function setItem(body: PythonBody, dict: DictValue, key: PythonValue, value: PythonValue, at: Node): void {
  const { type } = dict;
  const held = adapted(body, value, type.value);
  if (held.type !== type.value) refuse(`a ${type} cannot hold a value of type ${value.type}`, at);
  runDict(body, "_set", [dict, keyFor(body, dict, key, at), held], at);
}

export function removeItem(body: PythonBody, dict: DictValue, key: PythonValue, at: Node): void {
  runDict(body, "_delete", [dict, keyFor(body, dict, key, at)], at);
}

export function lowerDict(body: PythonBody, at: ExpressionOf<"dict">, expected?: ValueType): PythonValue {
  let type = expected && isDict(expected) ? expected : undefined;
  const entries = at.entries.map(({ key, value }): readonly [PythonValue, PythonValue] => {
    if (!key) return refuse("'**' in a dictionary is not supported", value);
    const lowered = [body.value(key, type?.keyType), body.value(value, type?.value)] as const;
    type ??= body.module.dictOf(lowered[0].type, lowered[1].type, at);
    return lowered;
  });
  if (!type) return refuse("an empty dictionary needs a type: name: dict[str, int] = {}", at);
  const dict = newDict(body, type);
  for (const [key, value] of entries) setItem(body, dict, key, value, at);
  return dict;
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
const INTERNAL: Readonly<Record<string, (body: PythonBody, args: readonly PythonValue[], at: Node) => PythonValue>> = {
  _parts: (_, [dict]) => ({ type: (dict as DictValue).type.parts, id: dict!.id }),
  _empty_like: (body, [dict]) => newDict(body, (dict as DictValue).type),
  _hash: (body, [key], at) => hashOf(body, key!, at),
  _slot: (body, [hash, size]) => {
    const { builder } = body;
    const [bits, count] = [hash!, size!].map(({ id }) => builder.emitUnary("i32.trunc_sat_f64_s", id, I32));
    const mask = builder.emitBinary("i32.sub", count!, builder.emitConst({ kind: "i32", value: 1 }, I32), I32);
    const slot = builder.emitBinary("js.bitand", bits!, mask, I32);
    return { type: "int", id: builder.emitUnary("f64.convert_i32_s", slot, F64), range: { min: 0, max: 2 ** 31 - 1 } };
  },
};

export function internalDictCall(body: PythonBody, name: string, at: ExpressionOf<"call">): PythonValue | undefined {
  if (body.module.name !== DICTIONARIES_MODULE || !Object.hasOwn(INTERNAL, name)) return undefined;
  const args = at.args.map((arg) => body.value(arg));
  return INTERNAL[name]!(body, args, at);
}

/** Equal values have the same one, also those of two types. */
function hashOf(body: PythonBody, key: PythonValue, at: Node): PythonValue {
  if (isTupleValue(key)) {
    const element = elementsOf(body, key);
    const hashes = key.type.elements.map((_, index) => hashOf(body, element(index), at));
    return hashes.reduce((left, right) => body.callPrelude("_mixed", left, right), hashes[0]!);
  }
  if (isUnionValue(key)) return eachArm(body, key, "int", (inside) => hashOf(body, inside, at).id);
  if (key.type === "str") return body.callPrelude("_text_hash", key);
  if (key.type === "float") return body.callPrelude("_number_hash", key);
  return body.callPrelude("_int_hash", { type: "int", id: numberOf(body, key).id });
}
