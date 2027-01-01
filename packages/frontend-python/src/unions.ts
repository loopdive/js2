// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Values of one of several types, `int | str`: a struct with the number of the type and the value. `Any` is one too. */
import { isMixed, plain, plainOrNone } from "./mixed-members.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { irBool } from "@loopdive/js2-core/ir/numeric/boolean-brand.js";
import type { IrClassId } from "@loopdive/js2-core/shared/contracts/ir-identity.js";
import type { PythonBody, PythonValue } from "./body.js";
import { isInstance } from "./classes.js";
import { isInstanceValue, isPresent, mappedInstance } from "./instances.js";
import { isLongTuple, tupleFrom } from "./long-tuples.js";
import { floatConstant, numberOf, rangeOf } from "./numbers.js";
import { isInteger, shortInteger } from "./objects/integer-values.js";
import { match } from "./open-types.js";
import {
  boxed,
  isMissing,
  isOptional,
  isOptionalValue,
  mapped,
  nothing,
  unboxed,
  withoutNothing,
} from "./optionals.js";
import { elementsOf, isTuple, newTuple, type TupleType, type TupleValue } from "./tuples.js";
import { structOf, type StructTypes, structTypes } from "./structs.js";
import {
  canBeKey,
  EXTERNREF,
  F64,
  I32,
  INTEGER,
  isNumeric,
  keyOf,
  partsOf,
  ReferenceType,
  unique,
  type ValueType,
} from "./types.js";
import { newList } from "./lists.js";

const FIELDS = [
  { name: "arm", type: I32 },
  { name: "number", type: F64 },
  { name: "reference", type: EXTERNREF },
];

/** The same in whatever order the types are written. */
const keyOfUnion = (arms: readonly ValueType[]): string => arms.map(keyOf).sort().join(" | ");

export class UnionType extends ReferenceType {
  readonly irType: StructTypes["irType"];
  readonly present: StructTypes["present"];

  constructor(
    readonly arms: readonly ValueType[],
    classId: IrClassId,
    /** Of a union that contains itself: it is among the elements of its lists. */
    private readonly name?: string,
  ) {
    super();
    const parameters = FIELDS.map(({ type }) => type);
    const { irType, present } = structTypes(classId, `${this}`, FIELDS, parameters);
    this.irType = irType;
    this.present = present;
  }

  get containsItself(): boolean {
    return this.name !== undefined;
  }

  override get canBeKey(): boolean {
    return this.arms.every(canBeKey);
  }

  override get inside(): readonly ValueType[] {
    return this.containsItself ? [] : this.arms;
  }

  override get key(): string {
    return this.name ?? keyOfUnion(this.arms);
  }

  override toString(): string {
    return this.name ?? this.arms.join(" | ");
  }
}

export type UnionValue = PythonValue & { readonly type: UnionType };
/** The types that a value of `type` can have if it is not None. */
export const armsOf = (type: ValueType): readonly ValueType[] => {
  const inside = withoutNothing(type);
  return isUnion(inside) ? inside.arms : [inside];
};

export const isUnion = (type: ValueType): type is UnionType => type instanceof UnionType;
export const isUnionValue = (value: PythonValue): value is UnionValue => isUnion(value.type);

/** The unions of a program, each of which exists once, in whatever order its types are written. */
export class UnionTypes {
  private readonly known = new Map<string, UnionType>();

  constructor(private readonly classId: () => IrClassId) {}

  of(types: readonly ValueType[]): ValueType {
    const arms = [...new Set(types.flatMap((type) => (isUnion(type) ? type.arms : [type])))];
    if (arms.length === 1) return arms[0]!;
    return unique(this.known, keyOfUnion(arms), () => new UnionType(arms, this.classId()));
  }

  /** The union `name` of the types that `armsOf` answers for it. */
  recursive(name: string, armsOf: (union: UnionType) => readonly ValueType[]): UnionType {
    const arms: ValueType[] = [];
    const union = new UnionType(arms, this.classId(), name);
    arms.push(...armsOf(union));
    return union;
  }
}

/**
 * `Any`: None or a value of one of the types that JSON has. Where the program has not asked for the type, `any-code.ts`
 * does, while the program runs. Also what is left of it for a value that is not None.
 */
export const isAny = (type: ValueType): boolean =>
  isOptional(type) ? isAny(type.element) : isUnion(type) && type.containsItself;

/** Whether a value of `type` can be each value of the type `given`. */
export function canHold(type: ValueType, given: ValueType): boolean {
  if (type === given || (type === INTEGER && given === "int")) return true;
  if (isTuple(type)) return isTuple(given) && areHeld(type, given);
  if (isLongTuple(type)) return isTuple(given) && given.elements.every((each) => canHold(type.element, each));
  if (isOptional(type))
    return canHold(type.element, isOptional(given) && given.nothing === type.nothing ? given.element : given);
  return isUnion(type) && (isUnion(given) ? given.arms : [given]).every((arm) => type.arms.includes(arm));
}

/** Nothing can change a tuple, so one of other types can take its place if it has room for each element. */
const areHeld = ({ elements }: TupleType, given: TupleType): boolean =>
  elements.length === given.elements.length && elements.every((type, index) => canHold(type, given.elements[index]!));

/** `value`, whose type is one of the union's, as a value of the union. */
export function united(body: PythonBody, type: UnionType, value: PythonValue): PythonValue {
  const { builder } = body;
  const arm = type.arms.indexOf(value.type);
  // An instance can be None, which is none of the types.
  if (isInstanceValue(value) && !isPresent(body, value)) body.failIf(builder.emitRefIsNull(value.id), "_none_in_union");
  const fields = isNumeric(value.type)
    ? [numberOf(body, value).id, builder.emitConst({ kind: "null", ty: EXTERNREF }, EXTERNREF)]
    : [floatConstant(body, 0), body.intoStorage(value, EXTERNREF)];
  const id = builder.emitClassNew(type.present.shape, [builder.emitConst({ kind: "i32", value: arm }, I32), ...fields]);
  return { type, id, isNot: type.arms.filter((each) => each !== value.type).map(keyOf) };
}

/** Whether a value of the union `type` stays one: in our own `json`, and with an instance, which cannot be an object. */
const hasNoObject = (body: PythonBody, type: ValueType): boolean =>
  body.module.isRewritten ||
  (isOptional(type) ? hasNoObject(body, type.element) : isUnion(type) && type.arms.some(isInstance));

/** `value` as a value of `type`, if that has room for each value of its own type or if it is `Any`; else as it is. */
export function adapted(body: PythonBody, value: PythonValue, type: ValueType): PythonValue {
  if (value.type === type) return value;
  match(body.runtime?.knowledge, value.type, type);
  if (type === INTEGER && value.type === "int") return { ...value, type, range: rangeOf(value) };
  // An `Any` has the bound of `int`, and so has a number that can be something else, too, where objects are no way out.
  if (isInteger(value) && type !== "int" && (isAny(type) || (hasNoObject(body, type) && canHold(type, "int"))))
    return adapted(body, shortInteger(body, value), type);
  if (isMixed(value) && !canHold(type, value.type)) {
    // The text of such a member is not that of its value, and nobody could tell them apart in a place for both.
    const isShown = value.type.definition.enumeration!.showsValue;
    if (!isShown && type !== "float") return value;
    return adapted(body, (isOptional(type) ? plainOrNone : plain)(body, value), type);
  }
  if (!canHold(type, value.type)) return isAny(value.type) ? narrowed(body, value, type) : value;
  const element = (index: number): PythonValue => elementsOf(body, value as TupleValue)(index);
  if (isTuple(type)) {
    return newTuple(
      body,
      type.elements.map((each, index) => adapted(body, element(index), each)),
    );
  }
  if (isLongTuple(type)) {
    const { elements } = value.type as TupleType;
    const values = elements.map((_, index) => adapted(body, element(index), type.element));
    return tupleFrom(newList(body, type.list, values));
  }
  if (isOptional(type)) {
    const missing = (): IrValueId => nothing(body, type).id;
    if (isInstanceValue(value) && !isPresent(body, value)) {
      return mappedInstance(body, value, type, (inside) => adapted(body, inside, type).id, missing);
    }
    if (!isOptionalValue(value)) return boxed(body, type, adapted(body, value, type.element));
    return mapped(body, value, type, (inside) => boxed(body, type, adapted(body, inside, type.element)).id, missing);
  }
  const wide = type as UnionType;
  return isUnionValue(value)
    ? eachArm(body, value, wide, (inside) => united(body, wide, inside).id)
    : united(body, wide, value);
}

/** `value` as the part `index` of a container of `type`, as far as that can hold it. */
export function heldBy(body: PythonBody, type: ValueType, index: number, value: PythonValue): PythonValue {
  const part = partsOf(type)[index]!;
  if (value.type === INTEGER && part === "int") body.runtime?.knowledge.lengthen(keyOf(type), index);
  return adapted(body, value, part);
}

/** `value` where the program looks for an equal one of the type `type`: its own text shows nowhere. */
export const sought = (body: PythonBody, type: ValueType, value: PythonValue): PythonValue =>
  canHold(type, value.type) ? value : plain(body, value);

/** `value`, an `Any`, where the program declares the type `type`: Python goes on with any value there, this program ends. */
function narrowed(body: PythonBody, value: PythonValue, type: ValueType): PythonValue {
  if (isOptional(type)) {
    if (!isOptionalValue(value)) return boxed(body, type, narrowed(body, value, type.element));
    const missing = (): IrValueId => nothing(body, type).id;
    return mapped(body, value, type, (inside) => boxed(body, type, narrowed(body, inside, type.element)).id, missing);
  }
  if (isOptionalValue(value)) {
    if (!canHold(value.type, type)) return value;
    body.failIf(isMissing(body, value), "_other_type", `${type}`);
    return narrowed(body, unboxed(body, value), type);
  }
  const union = value as UnionValue;
  const arm = union.type.arms.indexOf(type);
  if (arm < 0) return value;
  const { builder } = body;
  body.failIf(builder.emitUnary("i32.eqz", isArm(body, union, arm), irBool()), "_other_type", `${type}`);
  return inUnion(body, union, type);
}

/** Whether the value in `value` is of the type with this number. */
function isArm({ builder }: PythonBody, { type, id }: UnionValue, index: number): IrValueId {
  const arm = builder.emitClassGet(structOf(builder, id, type), "arm", I32);
  return builder.emitBinary("i32.eq", arm, builder.emitConst({ kind: "i32", value: index }, I32), irBool());
}

/** The value in `value`, which is surely of the type `arm`. */
export function inUnion(body: PythonBody, { type, id }: UnionValue, arm: ValueType): PythonValue {
  const { builder } = body;
  const struct = structOf(builder, id, type);
  if (!isNumeric(arm)) return body.fromStorage(arm, builder.emitClassGet(struct, "reference", EXTERNREF));
  const number = builder.emitClassGet(struct, "number", F64);
  return {
    type: arm,
    id: arm === "bool" ? builder.emitBinary("f64.ne", number, floatConstant(body, 0), irBool()) : number,
  };
}

/** What `lower` gives for the value in `value`, whatever type it has. */
export function eachArm(
  body: PythonBody,
  value: UnionValue,
  type: ValueType,
  lower: (inside: PythonValue) => IrValueId,
): PythonValue {
  const { arms } = value.type;
  const from = (index: number): IrValueId => {
    const inside = (): IrValueId => lower(inUnion(body, value, arms[index]!));
    return index + 1 === arms.length
      ? inside()
      : body.choose(type, isArm(body, value, index), inside, () => from(index + 1)).id;
  };
  return { type, id: from(0) };
}
