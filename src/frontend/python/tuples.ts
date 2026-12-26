// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Tuples: structs that never change, one type for each list of element types. */
import type { IrClassId } from "../../shared/contracts/ir-identity.js";
import type { PythonBody, PythonValue } from "./body.js";
import { structOf, type StructTypes, structTypes } from "./structs.js";
import { keyOf, ownStorage, ReferenceType, type ValueType } from "./types.js";

export class TupleType extends ReferenceType {
  readonly irType: StructTypes["irType"];
  readonly present: StructTypes["present"];

  constructor(
    readonly elements: readonly ValueType[],
    classId: IrClassId,
  ) {
    super();
    const fields = elements.map((type, index) => ({ name: `${index}`, type: ownStorage(type) }));
    const { irType, present } = structTypes(
      classId,
      `${this}`,
      fields,
      fields.map(({ type }) => type),
    );
    this.irType = irType;
    this.present = present;
  }

  override get key(): string {
    return `tuple[${this.elements.map(keyOf).join()}]`;
  }

  override toString(): string {
    return `tuple[${this.elements.join(", ")}]`;
  }
}

export const isTuple = (type: ValueType): type is TupleType => type instanceof TupleType;

/** The tuple types of a program, each of which exists once. */
export class TupleTypes {
  private readonly known: TupleType[] = [];

  constructor(private readonly classId: () => IrClassId) {}

  of(elements: readonly ValueType[]): TupleType {
    const isWanted = (type: TupleType): boolean =>
      type.elements.length === elements.length && type.elements.every((each, index) => each === elements[index]);
    let found = this.known.find(isWanted);
    if (!found) {
      found = new TupleType(elements, this.classId());
      this.known.push(found);
    }
    return found;
  }
}

export function newTuple(body: PythonBody, values: readonly PythonValue[]): PythonValue {
  const type = body.module.tupleOf(values.map((value) => value.type));
  const ids = values.map((value) => body.intoStorage(value, ownStorage(value.type)));
  return { type, id: body.builder.emitClassNew(type.present.shape, ids) };
}

export type TupleValue = PythonValue & { readonly type: TupleType };
export const isTupleValue = (value: PythonValue): value is TupleValue => isTuple(value.type);

/** The reader of the elements of `tuple`. */
export function elementsOf(body: PythonBody, { type, id }: TupleValue): (index: number) => PythonValue {
  const { builder } = body;
  const struct = structOf(builder, id, type);
  return (index) => {
    const element = type.elements[index]!;
    return body.fromStorage(element, builder.emitClassGet(struct, `${index}`, ownStorage(element)));
  };
}
