// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10028) A typed array of `analysis/object-flow/proven-arrays.ts`: a struct that holds the vector of its numbers, so
 * that a field, a parameter or a result refers to it like to any other struct, also where it can be null. What an access
 * does with the vector is the business of `arrays/number-buffer-lowering.ts`.
 *
 * (#10800) Where one place holds typed arrays of several kinds, all of them have a vector of f64s, which holds the numbers
 * of each, and say of which kind they are: a store rounds to it, and a read does not ask.
 */
import type { ts } from "../../ts-api.js";
import type { Listing } from "../analysis/object-flow/memory-questions.js";
import { toF64 } from "../arrays/number-buffer-lowering.js";
import { kindNumber, type NumberMemoryAccess, typedArrayAccess } from "../arrays/number-memory-access.js";
import type { ElementsByIndex } from "../arrays/place-loops.js";
import { eachNumber, numbersOfList, typedArrayConstructor } from "../arrays/typed-array-copies.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { typedArrayType } from "../core/number-buffers.js";
import { irDynamic } from "../core/types.js";
import type { NumberMemory } from "../dynamic/source-number-buffers.js";
import { throwRealmError } from "../realm/realm-intrinsics.js";
import { throwIfNullish } from "./present-values.js";
import { provenElements, throwsForNullish } from "./proven-array-iteration.js";
import { arrayToFill } from "./proven-array-making.js";
import { provenArray } from "./proven-array-views.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { SealedArrays, SealedMemory } from "./sealed-facts.js";
import { ELEMENTS_SLOT, I32, KIND_SLOT, type SealedShapes, type StructShape } from "./sealed-shapes.js";
import { boxed, provenInstance } from "./sealed-values.js";

export interface TypedArrayStructs {
  /** The typed array of the numbers in `vector`, which `new` makes. */
  make(builder: IrFunctionBuilder, vector: IrValueId, memory: NumberMemory): IrValueId;
  /** What the struct `array` holds; `operation` throws where that is null or undefined. */
  open(builder: IrFunctionBuilder, array: IrValueId, memory: NumberMemory, operation: () => void): OpenTypedArray;
  /** (#10800) How to read the value of `source`, of which the array with this `memory` is made, where that is a list. */
  listAt(
    source: ts.Expression,
    memory: NumberMemory,
  ): ((builder: IrFunctionBuilder, list: IrValueId) => ElementsByIndex) | undefined;
}

interface OpenTypedArray {
  readonly vector: IrValueId;
  /** Where it can be of several. */
  readonly kind?: IrValueId;
}

type Shapes = Pick<SealedShapes, "arrayOf">;

export const typedArrayShapeOf = (
  { element, kinds }: Pick<SealedMemory, "element" | "kinds">,
  shapes: Shapes,
): StructShape => shapes.arrayOf({ form: "typed", elements: kinds ? "mixed" : element });

const memoryInStruct = ({ element, ...struct }: SealedMemory): NumberMemory => ({ element, struct });

function opened(builder: IrFunctionBuilder, array: IrValueId, memory: NumberMemory, shapes: Shapes): OpenTypedArray {
  const { kinds } = memory.struct!;
  const instance = provenInstance(builder, array, typedArrayShapeOf({ element: memory.element, kinds }, shapes).shape);
  const vector = builder.emitClassGet(instance, ELEMENTS_SLOT, typedArrayType(memory));
  return kinds && kinds.length > 1 ? { vector, kind: builder.emitClassGet(instance, KIND_SLOT, I32) } : { vector };
}

/** The elements of `array`, which is neither null nor undefined. */
function elementsOf(
  builder: IrFunctionBuilder,
  array: IrValueId,
  memory: NumberMemory,
  shapes: Shapes,
): NumberMemoryAccess {
  const { vector, kind } = opened(builder, array, memory, shapes);
  return typedArrayAccess(vector, memory, builder, kind);
}

export function typedArrayStructs(shapes: Shapes, listAt: ListReader = () => undefined): TypedArrayStructs {
  return {
    make(builder, vector, { element, struct }) {
      const { kinds } = struct!;
      // No null prototype: that is the mark of an instance that stands for undefined.
      const prototype = builder.emitCoerceToExternref(builder.emitDynUndefined());
      const parts = [prototype, vector, ...(kinds ? [kindNumber(builder, kinds[0]!)] : [])];
      return builder.emitBox(
        builder.emitClassNew(typedArrayShapeOf({ element, kinds }, shapes).shape, parts),
        irDynamic(),
      );
    },
    open(builder, array, memory, operation) {
      const present = memory.struct!.mayBeNullish ? throwIfNullish(builder, array, operation) : array;
      return opened(builder, present, memory, shapes);
    },
    listAt,
  };
}

type ListReader = TypedArrayStructs["listAt"];

/** How the lists of some code are read. */
export const listReader =
  ({ listedFor }: Pick<SealedArrays, "listedFor">, shapes: SealedShapes): ListReader =>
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
