// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8114) An array iterator (§23.1.5.3), (#8126) a Map or Set iterator (§24.1.5.3, §24.2.5.3) and (#8129) a String
 * iterator (§22.1.5.3), the bodies of `js.object.create-*-iterator` and `js.object.iterator-*`: an ordinary object
 * with three private slots, [[IteratedObject]] (`null` once the iterator is exhausted), the next index and the
 * iteration kind (its selector). A collection iterator's index is that of the next entry of the collection's storage
 * it reads; a String iterator's, the code unit its next code point starts at.
 */
import type { RealmBrand } from "../../../shared/contracts/realm-brands.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { nativeObjectHeader } from "./ordinary-object-storage-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

/** The private slots in field order, as offsets from the carrier's first. */
export const ITERATOR_SLOT = Object.freeze({ object: 0, index: 1, kind: 2 } as const);

export interface IteratorOperands {
  readonly iteratorTypeIdx: number;
  /** (#8480) The index of the carrier's first private slot. */
  readonly firstSlot: number;
}
export interface IteratorCreateOperands extends IteratorOperands {
  readonly objectTypeIdx: number;
  readonly mapTypeIdx: number;
  /** The realm's initializer and the global holding the iterator's prototype once it has run. */
  readonly initializer: FuncHandle;
  readonly prototype: number;
  readonly brand: RealmBrand;
}

const get = (index: number): PlainInstr => ({ op: "local.get", index });

/** The iterator in param 0, cast. */
const iterator = (d: IteratorOperands): NeutralInstr[] => [
  get(0),
  { op: "value.to_object" },
  { op: "object.as", type: d.iteratorTypeIdx },
];

/** `(object, kind) -> iterator`: CreateArrayIterator (§23.1.5.1) or CreateMapIterator / CreateSetIterator, index 0. */
export function buildIteratorCreate(d: IteratorCreateOperands): SourceObjectDefinition {
  return {
    locals: [],
    body: [
      { op: "call", funcIdx: d.initializer },
      ...nativeObjectHeader(d.objectTypeIdx, d.mapTypeIdx, [{ op: "global.get", index: d.prototype }], d.brand),
      get(0),
      { op: "f64.const", value: 0 },
      get(1),
      { op: "record.new", type: d.iteratorTypeIdx },
      { op: "value.from_object" },
    ],
  };
}

/** `(iterator) -> slot`: the private slot `slot` of the iterator. */
export const buildIteratorField = (d: IteratorOperands, slot: keyof typeof ITERATOR_SLOT): SourceObjectDefinition => ({
  locals: [],
  body: [...iterator(d), { op: "record.get", type: d.iteratorTypeIdx, field: d.firstSlot + ITERATOR_SLOT[slot] }],
});

/** `(iterator, object, index)`: the iterator's [[IteratedObject]] and next index written. */
export function buildIteratorAdvance(d: IteratorOperands): SourceObjectDefinition {
  return {
    locals: [],
    body: [
      ...iterator(d),
      get(1),
      { op: "record.set", type: d.iteratorTypeIdx, field: d.firstSlot + ITERATOR_SLOT.object },
      ...iterator(d),
      get(2),
      { op: "record.set", type: d.iteratorTypeIdx, field: d.firstSlot + ITERATOR_SLOT.index },
    ],
  };
}
