// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Iterators: what a generator returns. All others are generators of `iterables.ts`. */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { IrFuncRef } from "@loopdive/js2-core/ir/core/value-references.js";
import type { IrClassFieldDescriptor, IrType } from "@loopdive/js2-core/ir/core/types.js";
import type { IrClassId } from "@loopdive/js2-core/shared/contracts/ir-identity.js";
import { isDict, isView } from "./dictionaries.js";
import type { PythonBody, PythonValue } from "./body.js";
import { isLongTuple } from "./long-tuples.js";
import { isCollection } from "./collection-type.js";
import { type StructTypes, structOf, structTypes } from "./structs.js";
import { I32, irTypeOf, isList, ownStorage, ReferenceType, type ValueType } from "./types.js";

/** Where the code goes on: `PLACES`, or behind the `yield` with this number. */
const PLACE = "[[place]]";
/** What the last `yield` gave. */
const GIVEN = "[[given]]";

/** The iterators that one generator makes: its variables, and where its code goes on. */
export class IteratorType extends ReferenceType {
  readonly irType: StructTypes["irType"];
  readonly present: StructTypes["present"];
  /** Runs the code up to the next `yield`, and answers whether there was one. */
  advance!: IrFuncRef;
  /** They grow while the code of the generator is translated, before the first iterator is made. */
  private readonly layout: IrClassFieldDescriptor[] = [{ name: PLACE, type: I32 }];
  private readonly contents: IrType[] = [I32];
  private given: ValueType | undefined;

  constructor(
    override readonly key: string,
    classId: IrClassId,
    /** What it gives, if that is declared. */
    element: ValueType | undefined,
  ) {
    super();
    const { irType, present } = structTypes(classId, key, this.layout, this.contents);
    this.irType = irType;
    this.present = present;
    if (element) this.give(element);
  }

  /** The code gives a value of `type`. */
  give(type: ValueType): void {
    this.given ??= type;
    this.hold(GIVEN, type);
  }

  override get inside(): readonly ValueType[] {
    return this.given ? [this.given] : [];
  }

  /** What it gives; undefined as long as no code says it. */
  get element(): ValueType | undefined {
    return this.given;
  }

  /** Make sure that there is a field `name` of `type`. */
  hold(name: string, type: ValueType): void {
    if (this.layout.some((field) => field.name === name)) return;
    const storage = ownStorage(type);
    this.layout.push({ name, type: storage });
    this.contents.push(storage);
  }

  override toString(): string {
    return `Iterator[${this.given}]`;
  }
}

export type IteratorValue = PythonValue & { readonly type: IteratorType };
export const isIterator = (type: ValueType): type is IteratorType => type instanceof IteratorType;
export const isIteratorValue = (value: PythonValue): value is IteratorValue => isIterator(value.type);

/** The fields of the iterator `id`. */
export function fieldsOf(body: PythonBody, { type, id }: IteratorValue) {
  const { builder } = body;
  const struct = structOf(builder, id, type);
  return {
    place: () => builder.emitClassGet(struct, PLACE, I32),
    setPlace: (place: IrValueId) => builder.emitClassSet(struct, PLACE, place),
    read: (name: string, of: ValueType): PythonValue =>
      body.fromStorage(of, builder.emitClassGet(struct, name, ownStorage(of))),
    write: (name: string, value: PythonValue): void => {
      type.hold(name, value.type);
      builder.emitClassSet(struct, name, body.intoStorage(value, ownStorage(value.type)));
    },
    give: (value: PythonValue): void => {
      type.give(value.type);
      builder.emitClassSet(struct, GIVEN, body.intoStorage(value, ownStorage(value.type)));
    },
  };
}

/** Go on to the next value of `iterator`; false if there is none. */
export const advance = ({ builder }: PythonBody, { type, id }: IteratorValue): PythonValue => ({
  type: "bool",
  id: builder.emitCall(type.advance, [id], irTypeOf("bool"))!,
});

/** The value that `iterator` has gone on to. */
export const current = (body: PythonBody, iterator: IteratorValue): PythonValue =>
  fieldsOf(body, iterator).read(GIVEN, iterator.type.element!);

/** The type of the values that a loop over `type` gives; undefined if there is no such loop. */
export function elementOf(type: ValueType): ValueType | undefined {
  if (isIterator(type) || isList(type) || isLongTuple(type) || isView(type) || isCollection(type)) return type.element;
  if (isDict(type)) return type.keyType;
  return type === "str" ? "str" : undefined;
}
