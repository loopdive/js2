// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8114) An array iterator (§23.1.5.3), the bodies of `js.object.create-array-iterator` and
 * `js.object.array-iterator-*`: an ordinary object with three private slots, [[IteratedObject]] (`null` once the
 * iterator is exhausted), [[ArrayIteratorNextIndex]] and [[ArrayIterationKind]] (the kind's selector).
 */
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY, ordinaryObjectStorageFields } from "./ordinary-object-storage-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

export const ARRAY_ITERATOR_FIELD = Object.freeze({
  object: OBJECT_FIELD.nextSeq + 1,
  index: OBJECT_FIELD.nextSeq + 2,
  kind: OBJECT_FIELD.nextSeq + 3,
} as const);

export interface ArrayIteratorOperands {
  readonly iteratorTypeIdx: number;
}
export interface ArrayIteratorCreateOperands extends ArrayIteratorOperands {
  readonly objectTypeIdx: number;
  readonly mapTypeIdx: number;
  /** The realm's initializer and the global holding %ArrayIteratorPrototype% once it has run. */
  readonly initializer: FuncHandle;
  readonly prototype: number;
  readonly brand: number;
}

const get = (index: number): Instr => ({ op: "local.get", index });

/** The array iterator in param 0, cast. */
const iterator = (d: ArrayIteratorOperands): Instr[] => [
  get(0),
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: d.iteratorTypeIdx },
];

/** `(object, kind) -> iterator`: CreateArrayIterator (§23.1.5.1), its next index 0. */
export function buildArrayIteratorCreate(d: ArrayIteratorCreateOperands): SourceObjectDefinition {
  return {
    locals: [],
    body: [
      { op: "call", funcIdx: d.initializer },
      { op: "global.get", index: d.prototype },
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: d.objectTypeIdx },
      ...ordinaryObjectStorageFields(d.mapTypeIdx, NATIVE_OBJECT_INITIAL_CAPACITY, d.brand),
      get(0),
      { op: "f64.const", value: 0 },
      get(1),
      { op: "struct.new", typeIdx: d.iteratorTypeIdx },
      { op: "extern.convert_any" },
    ],
  };
}

/** `(iterator) -> slot`: the private slot `field` of the iterator. */
export const buildArrayIteratorField = (
  d: ArrayIteratorOperands,
  field: keyof typeof ARRAY_ITERATOR_FIELD,
): SourceObjectDefinition => ({
  locals: [],
  body: [...iterator(d), { op: "struct.get", typeIdx: d.iteratorTypeIdx, fieldIdx: ARRAY_ITERATOR_FIELD[field] }],
});

/** `(iterator, object, index)`: the iterator's [[IteratedObject]] and [[ArrayIteratorNextIndex]] written. */
export function buildArrayIteratorAdvance(d: ArrayIteratorOperands): SourceObjectDefinition {
  return {
    locals: [],
    body: [
      ...iterator(d),
      get(1),
      { op: "struct.set", typeIdx: d.iteratorTypeIdx, fieldIdx: ARRAY_ITERATOR_FIELD.object },
      ...iterator(d),
      get(2),
      { op: "struct.set", typeIdx: d.iteratorTypeIdx, fieldIdx: ARRAY_ITERATOR_FIELD.index },
    ],
  };
}
