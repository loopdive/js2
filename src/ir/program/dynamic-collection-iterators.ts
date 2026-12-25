// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8126) Map and Set iterators (§24.1.5, §24.2.5) in the dynamic-value legalization: `entries`, `keys` and `values`
 * of a collection create one (`dynamic-collections.ts`), and %MapIteratorPrototype%.next and
 * %SetIteratorPrototype%.next step it (`dynamic-iterator-objects.ts`) over the collection's live entries in insertion
 * order. The iterator's index is a place between two entries (`collection-compaction-bodies.ts`), which stays right when
 * entries move, so an entry added while the iteration runs is visited and a removed one passed over.
 * A Set's entry holds its key as its value, so a Set iterator's `entries` answers `[value, value]`.
 */
import { COLLECTION_ENTRY } from "../../shared/contracts/keyed-collections.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { CollectionIteratorKind } from "./builtin-prototype-keys.js";
import type { InPlaceCall } from "./builtin-method-algorithms.js";
import { iteratorObjectNext, type IterationSource } from "./dynamic-iterator-objects.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, numberConst } from "./dynamic-value-types.js";

/** The source of a collection iterator of `family`: the next live entry at or after the index, and its parts. */
const collectionSource = (family: CollectionIteratorKind): IterationSource => ({
  family,
  seek: (b, _instr, object, index) => {
    const [position, zero, found, after] = Array.from({ length: 4 }, b.fresh);
    return {
      position,
      found,
      past: { index: after, instrs: [realmCall("js.object.collection-after", [object, position], after)] },
      instrs: [
        realmCall("js.object.collection-next", [object, index], position),
        numberConst(0, zero),
        { kind: "binary", op: "f64.ge", lhs: position, rhs: zero, result: found, resultType: BOOLEAN },
      ],
    };
  },
  key: (b, _instr, object, position) => (r) =>
    b.selectorCall("js.object.collection-entry", [object, position], COLLECTION_ENTRY.key, r),
  value: (b, _instr, object, position) => (r) =>
    b.selectorCall("js.object.collection-entry", [object, position], COLLECTION_ENTRY.value, r),
});

/** %MapIteratorPrototype%.next or %SetIteratorPrototype%.next (§24.1.5.2.1, §24.2.5.2.1) called on `call`'s receiver. */
export const collectionIteratorNext = (
  b: ObjectStaticBuilders,
  family: CollectionIteratorKind,
  call: InPlaceCall,
  result: IrValueId,
): IrInstr[] => iteratorObjectNext(b, collectionSource(family), call, result);
