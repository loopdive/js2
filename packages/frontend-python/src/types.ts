// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The static types of Python values and the IR types that carry them. */
import { asVal, irVal, irVec, type IrType } from "@loopdive/js2-core/ir/core/types.js";
import { irBool } from "@loopdive/js2-core/ir/numeric/boolean-brand.js";
import type { InstanceType } from "./classes.js";
import type { IteratorType } from "./iterators.js";
import type { LongTupleType } from "./long-tuples.js";
import type { PythonModule } from "./module.js";
import type { OpenType } from "./open-types.js";
import type { Node } from "./syntax.js";
import type { OptionalType } from "./optionals.js";
import type { UnionType } from "./unions.js";
import type { DictType, ViewType } from "./dictionaries.js";
import type { LambdaType } from "./lambda-type.js";
import type { DequeType } from "./deques.js";
import type { SetType } from "./sets.js";
import type { TupleType } from "./tuples.js";

export const F64 = irVal({ kind: "f64" });
export const I64 = irVal({ kind: "i64" });
export const I32 = irVal({ kind: "i32" });
export const EXTERNREF = irVal({ kind: "externref" });
export const STRING: IrType = { kind: "string" };

/** An `int` is an `f64` without a fraction, as exact as Python's own up to `MAX_INT` (`numbers.ts`). */
const SCALARS = { int: F64, float: F64, bool: irBool(), str: STRING } as const satisfies Record<string, IrType>;

export type ScalarType = keyof typeof SCALARS;
/** Every type exists once, so `===` compares them. */
export type ValueType =
  | ScalarType
  | ListType
  | TupleType
  | InstanceType
  | IteratorType
  | OptionalType
  | UnionType
  | DictType
  | SetType
  | DequeType
  | ViewType
  | ObjectType
  | IntegerType
  | OpenType
  | LambdaType
  | LongTupleType;
/** What a function returns: a value or nothing. */
export type ResultType = ValueType | "None";

export const isNumeric = (type: ValueType): boolean => type === "int" || type === "float" || type === "bool";
export const irTypeOf = (type: ValueType): IrType => (typeof type === "string" ? SCALARS[type] : type.irType);

/** Whether values of this type in the IR are addresses, such as those of CPython's objects. */
export const isAddress = (type: IrType): boolean => asVal(type)?.kind === "i32";

export const keyOf = (type: ValueType): string => (typeof type === "string" ? type : type.key);

/** What a variable of the module holds: a number, or a reference in the one form for all types. */
export const sharedStorage = (type: ValueType): IrType =>
  isNumeric(type) || isCounted(type) ? irTypeOf(type) : EXTERNREF;

/** What a list holds: a bool as a number, since lists have no `i32`. */
export const elementStorage = (type: ValueType): IrType => (type === "bool" ? F64 : sharedStorage(type));

/** The type with the key `key` among `known`, which gets the one that `make` makes if there is none. */
export function unique<T extends ReferenceType>(known: Map<string, T>, key: string, make: () => T): T {
  let found = known.get(key);
  if (!found) known.set(key, (found = make()));
  return found;
}

export abstract class ReferenceType {
  abstract readonly irType: IrType;
  private listed: ListType | undefined;

  /** The type of the lists of such values. */
  asElement(this: Exclude<ValueType, ScalarType>): ListType {
    this.listed ??= new ListType(this);
    return this.listed;
  }

  /** The types of what a value has inside. Those of an `Any` never have code of the program. */
  get inside(): readonly ValueType[] {
    return [];
  }

  /** The type of a container like those of this type with `inside`. Only types of containers have this. */
  containing?(module: PythonModule, inside: readonly ValueType[], at: Node): ValueType;

  /** Whether its values have a hash. */
  get canBeKey(): boolean {
    return false;
  }

  /** Whether a field with such a value has a part in the hash of its instance. */
  get hasHash(): boolean {
    return this.canBeKey;
  }

  /** The same for no other type, as its text can be for two classes with one name. */
  abstract readonly key: string;
  abstract toString(): string;
}

/** The address of one of CPython's objects (`objects/`): a value whose type is not known. */
class ObjectType extends ReferenceType {
  readonly irType = I32;
  readonly key = "object";

  override get canBeKey(): boolean {
    return true;
  }

  override toString(): string {
    return this.key;
  }
}

export const OBJECT = new ObjectType();

/** An integer of any length (`objects/integers.ts`). It can hold a reference to an object, too. */
class IntegerType extends ReferenceType {
  readonly irType = F64;
  readonly key = "integer";

  override get canBeKey(): boolean {
    return true;
  }

  /** Python has one type for all integers. */
  override toString(): string {
    return "int";
  }
}

export const INTEGER = new IntegerType();

/** Whether values of `type` are Python's `int`, short or not. */
export const isInt = (type: ValueType): boolean => type === "int" || type === INTEGER;

export const partsOf = (type: ValueType): readonly ValueType[] => (typeof type === "string" ? [] : type.inside);

/** Whether a value of `type` is an object of CPython or has one inside, which only another object can hold. */
export const holdsObjects = (type: ValueType): boolean => type === OBJECT || partsOf(type).some(holdsObjects);

/** Whether a value of `type` can be a reference to one of CPython's objects, which these count. */
export const isCounted = (type: unknown): boolean => type === OBJECT || type === INTEGER;

export class ListType extends ReferenceType {
  readonly irType: IrType;

  constructor(readonly element: ValueType) {
    super();
    this.irType = irVec(elementStorage(element));
  }

  override get inside(): readonly ValueType[] {
    return [this.element];
  }

  override containing(_: PythonModule, [element]: readonly ValueType[]): ListType {
    return listOf(element!);
  }

  override get key(): string {
    return `list[${keyOf(this.element)}]`;
  }

  override toString(): string {
    return `list[${this.element}]`;
  }
}

const SCALAR_LISTS: Readonly<Record<ScalarType, ListType>> = {
  int: new ListType("int"),
  float: new ListType("float"),
  str: new ListType("str"),
  bool: new ListType("bool"),
};

export const canBeKey = (type: ValueType): boolean => typeof type === "string" || type.canBeKey;
export const hasHash = (type: ValueType): boolean => typeof type === "string" || type.hasHash;
export const isScalar = (type: string): type is ScalarType => Object.hasOwn(SCALARS, type);
export const isList = (type: ValueType): type is ListType => type instanceof ListType;

export function listOf(element: ValueType): ListType {
  return typeof element === "string" ? SCALAR_LISTS[element] : element.asElement();
}

/** What a local variable or a field holds: an instance and a tuple keep their type there, but nothing with a vector. */
export const ownStorage = (type: ValueType): IrType =>
  type === "str" || irTypeOf(type).kind === "vec" ? EXTERNREF : irTypeOf(type);
