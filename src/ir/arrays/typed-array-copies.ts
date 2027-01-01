// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10800) What a typed array that is memory of numbers looks like to code that takes ordinary objects. */
import { IR_DYN_LENGTH_OF_ARRAY_LIKE } from "../../shared/contracts/dynamic-for-of-helper.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { NumberBufferElement } from "../core/number-buffers.js";
import { TYPED_ARRAYS } from "../dynamic/number-memory-allocations.js";
import type { NumberMemory } from "../dynamic/source-number-buffers.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { lowerRealmIntrinsicRead } from "../realm/realm-intrinsics.js";
import { loadNumber, type NumberMemoryAccess } from "./number-memory-access.js";
import { type ElementsByIndex, i32, placeLoop } from "./place-loops.js";

const CONSTRUCTORS = new Map([...TYPED_ARRAYS].map(([name, [element]]) => [element, name]));

const constructorOf = (kind: NumberBufferElement, builder: IrFunctionBuilder): IrValueId =>
  lowerRealmIntrinsicRead(`%${CONSTRUCTORS.get(kind)!}%`, builder);

/** The language's constructor of the typed array. */
export const typedArrayConstructor = ({ byKind }: NumberMemoryAccess, builder: IrFunctionBuilder): IrValueId =>
  byKind((kind) => constructorOf(kind, builder), irDynamic());

/** The numbers that the language's constructor of the `kind` takes out of an ordinary `list`. */
export function numbersOfList(kind: NumberBufferElement, list: IrValueId, builder: IrFunctionBuilder): ElementsByIndex {
  const made = builder.emitDynConstruct(constructorOf(kind, builder), [list]);
  return {
    length: () => builder.emitCall(irRuntimeFuncRef(IR_DYN_LENGTH_OF_ARRAY_LIKE), [made], irVal({ kind: "f64" }))!,
    at: (index) => builder.emitDynMemberGet(made, builder.emitBox(index, irDynamic(JS_TAG_IDS.NumberF64))),
  };
}

/** Hands each element to `take`, with its index. */
export function eachNumber(
  elements: NumberMemoryAccess,
  memory: NumberMemory,
  builder: IrFunctionBuilder,
  take: (index: IrValueId, number: IrValueId) => void,
): void {
  placeLoop(builder, i32(builder, 0), elements.length(), (place) => {
    const index = builder.emitUnary("f64.convert_i32_s", place, irVal({ kind: "f64" }));
    take(index, loadNumber(elements, place, memory, builder));
  });
}
