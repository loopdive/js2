// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Values of one of several types, `int | str`: a struct with the number of the type and the value. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import type { IrClassId } from "../../shared/contracts/ir-identity.js";
import type { PythonBody, PythonValue } from "./body.js";
import { isInstanceValue, isPresent } from "./instances.js";
import { floatConstant, numberOf } from "./numbers.js";
import { boxed, isOptional } from "./optionals.js";
import { structOf, type StructTypes, structTypes } from "./structs.js";
import { EXTERNREF, F64, I32, isNumeric, keyOf, ReferenceType, type ValueType } from "./types.js";

const FIELDS = [
  { name: "arm", type: I32 },
  { name: "number", type: F64 },
  { name: "reference", type: EXTERNREF },
];

export class UnionType extends ReferenceType {
  readonly irType: StructTypes["irType"];
  readonly present: StructTypes["present"];

  constructor(
    readonly arms: readonly ValueType[],
    classId: IrClassId,
  ) {
    super();
    const parameters = FIELDS.map(({ type }) => type);
    const { irType, present } = structTypes(classId, `${this}`, FIELDS, parameters);
    this.irType = irType;
    this.present = present;
  }

  override get key(): string {
    return this.arms.map(keyOf).join(" | ");
  }

  override toString(): string {
    return this.arms.join(" | ");
  }
}

export type UnionValue = PythonValue & { readonly type: UnionType };
export const isUnion = (type: ValueType): type is UnionType => type instanceof UnionType;
export const isUnionValue = (value: PythonValue): value is UnionValue => isUnion(value.type);

/** The unions of a program, each of which exists once, in whatever order its types are written. */
export class UnionTypes {
  private readonly known = new Map<string, UnionType>();

  constructor(private readonly classId: () => IrClassId) {}

  of(types: readonly ValueType[]): ValueType {
    const arms = [...new Set(types.flatMap((type) => (isUnion(type) ? type.arms : [type])))];
    if (arms.length === 1) return arms[0]!;
    const key = arms.map(keyOf).sort().join(" | ");
    const found = this.known.get(key) ?? new UnionType(arms, this.classId());
    this.known.set(key, found);
    return found;
  }
}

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

/** `value` as a value of `type`, if that is a type of several of which its own is one, or can be None. */
export function adapted(body: PythonBody, value: PythonValue, type: ValueType): PythonValue {
  if (value.type === type) return value;
  if (isOptional(type)) {
    const inside = adapted(body, value, type.element);
    return inside.type === type.element ? boxed(body, type, inside) : value;
  }
  return isUnion(type) && type.arms.includes(value.type) ? united(body, type, value) : value;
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
  const { builder } = body;
  const { arms } = value.type;
  const isArm = (index: number): IrValueId => {
    const arm = builder.emitClassGet(structOf(builder, value.id, value.type), "arm", I32);
    return builder.emitBinary("i32.eq", arm, builder.emitConst({ kind: "i32", value: index }, I32), irBool());
  };
  const from = (index: number): IrValueId => {
    const inside = (): IrValueId => lower(inUnion(body, value, arms[index]!));
    return index + 1 === arms.length ? inside() : body.choose(type, isArm(index), inside, () => from(index + 1)).id;
  };
  return { type, id: from(0) };
}
