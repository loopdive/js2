// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10800) Copies between a proven typed array (`proven-typed-arrays.ts`) and the lists and ordinary typed arrays of the program. */
import type { ts } from "../../ts-api.js";
import type { Listing } from "../analysis/object-flow/memory-questions.js";
import { toF64 } from "../arrays/number-buffer-lowering.js";
import { eachNumber, numbersOfList, typedArrayConstructor } from "../arrays/typed-array-copies.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { throwRealmError } from "../realm/realm-intrinsics.js";
import { throwIfNullish } from "./present-values.js";
import { provenElements, throwsForNullish } from "./proven-array-iteration.js";
import { arrayToFill } from "./proven-array-making.js";
import { provenArray } from "./proven-array-views.js";
import { elementsOf, memoryInStruct, type TypedArrayStructs } from "./proven-typed-arrays.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { SealedArrays, SealedMemory } from "./sealed-facts.js";
import type { SealedShapes } from "./sealed-shapes.js";
import { boxed } from "./sealed-values.js";

/** How the lists of some code are read. */
export const listReader =
  ({ listedFor }: Pick<SealedArrays, "listedFor">, shapes: SealedShapes): TypedArrayStructs["listAt"] =>
  (source, { element, struct }) => {
    const array = listedFor(source);
    if (array === undefined) return undefined;
    if (array === "ordinary") return (builder, list) => numbersOfList(struct!.kinds?.[0] ?? element, list, builder);
    return (builder, list) => provenElements(builder, provenArray(builder, list, array, shapes));
  };

function throwForNoArray(builder: IrFunctionBuilder, nullish: IrValueId, { by }: Listing): void {
  if (by === "Array.from") throwsForNullish(builder, nullish);
  else throwRealmError("%TypeError%", `${by} called on null or undefined`, builder);
}

/** (#10800) `Array.from(array)` and `Array.prototype.slice.call(array)`, whose results are ordinary arrays. */
export function listTypedArray(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  { lists }: SealedArrays,
  shapes: SealedShapes,
  { value }: SealedCallSource,
): IrValueId | undefined {
  const listing = lists.get(call);
  if (!listing) return undefined;
  const memory = memoryInStruct(listing.memory);
  const given = value(listing.array);
  const array = listing.memory.mayBeNullish
    ? throwIfNullish(builder, given, () => throwForNoArray(builder, given, listing))
    : given;
  const elements = elementsOf(builder, array, memory, shapes);
  const list = arrayToFill(builder, undefined, shapes, toF64(elements.length(), builder));
  eachNumber(elements, memory, builder, list.store);
  return list.value;
}

/** (#10800) An ordinary typed array with the same numbers, for the console. */
export function ordinaryTypedArray(
  builder: IrFunctionBuilder,
  array: IrValueId,
  known: SealedMemory,
  shapes: SealedShapes,
): IrValueId {
  const memory = memoryInStruct(known);
  const elements = elementsOf(builder, array, memory, shapes);
  const length = boxed(builder, toF64(elements.length(), builder));
  const copy = builder.emitDynConstruct(typedArrayConstructor(elements, builder), [length]);
  eachNumber(elements, memory, builder, (index, number) =>
    builder.emitDynMemberSet(copy, boxed(builder, index), boxed(builder, number), false),
  );
  return copy;
}
