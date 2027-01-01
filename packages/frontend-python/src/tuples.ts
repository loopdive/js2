// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Tuples: structs that never change, one type for each list of element types. */
import type { IrClassId } from "@loopdive/js2-core/shared/contracts/ir-identity.js";
import type { PythonBody, PythonValue } from "./body.js";
import type { PythonModule } from "./module.js";
import { structOf, type StructTypes, structTypes } from "./structs.js";
import { canBeKey, keyOf, ownStorage, ReferenceType, unique, type ValueType } from "./types.js";

const keyOfTuple = (elements: readonly ValueType[]): string => `tuple[${elements.map(keyOf).join()}]`;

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

  override get canBeKey(): boolean {
    return this.elements.every(canBeKey);
  }

  override get inside(): readonly ValueType[] {
    return this.elements;
  }

  override containing(module: PythonModule, inside: readonly ValueType[]): TupleType {
    return module.tupleOf(inside);
  }

  override get key(): string {
    return keyOfTuple(this.elements);
  }

  override toString(): string {
    return `tuple[${this.elements.join(", ")}]`;
  }
}

export const isTuple = (type: ValueType): type is TupleType => type instanceof TupleType;

/** The tuple types of a program, each of which exists once. */
export class TupleTypes {
  private readonly known = new Map<string, TupleType>();

  constructor(private readonly classId: () => IrClassId) {}

  of(elements: readonly ValueType[]): TupleType {
    return unique(this.known, keyOfTuple(elements), () => new TupleType(elements, this.classId()));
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
