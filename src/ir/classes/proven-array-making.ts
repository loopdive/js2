// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9115, #9151, #9480) The code that makes a proven array, in one of its two forms (`proven-array-forms.ts`). */
import ts from "typescript";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic, type IrType, irVec } from "../core/types.js";
import { arrayElements, setElement } from "./proven-array-elements.js";
import { when } from "./proven-array-forms.js";
import { lengthInVector, word } from "./proven-array-keys.js";
import type { SealedArray } from "./sealed-facts.js";
import { CARRIER, I32, type SealedShapes } from "./sealed-shapes.js";
import { boxed, emptyContent, numberOf } from "./sealed-values.js";

/** What the lowering of the code around it supplies. */
export interface ArraySource {
  /** An element or a length. */
  lower(element: ts.Expression): IrValueId;
  /** The call or `new` as an ordinary one, whose length no vector has: it may be no length, or undefined, an element. */
  makeOrdinary(length: IrValueId): IrValueId;
}

/** The array that a literal, `new Array(…)` or `Array(…)` makes. */
export function makeProvenArray(
  builder: IrFunctionBuilder,
  node: ts.Expression,
  array: SealedArray,
  shapes: SealedShapes,
  source: ArraySource,
): IrValueId {
  const { shape } = shapes.arrayOf(array);
  const elements = arrayElements(builder, array, shapes);
  const { type, hole, into, stored } = elements;
  const held = (contents: readonly IrValueId[], as: IrType) => builder.emitVecNewFixed(contents.map(stored), type, as);
  const make = (contents: readonly IrValueId[], others: (made: IrValueId) => IrValueId): IrValueId => {
    const made = held(contents, irVec(type));
    // No null prototype: that is the mark of an instance that stands for undefined.
    const prototype = builder.emitCoerceToExternref(builder.emitDynUndefined());
    return builder.emitBox(builder.emitClassNew(shape, [prototype, made, others(made)]), irDynamic());
  };
  const noOthers = () => emptyContent(builder, { kind: "object", type: CARRIER });
  if (ts.isArrayLiteralExpression(node)) {
    const each = (element: ts.Expression) => (ts.isOmittedExpression(element) ? hole() : into(source.lower(element)));
    const contents = node.elements.map(each);
    if (array.form === "growing") return make(contents, noOthers);
    return builder.emitBox(held(contents, { kind: "class", shape }), irDynamic());
  }
  const args = (node as ts.NewExpression | ts.CallExpression).arguments ?? [];
  if (args.length !== 1)
    return make(
      args.map((element) => into(source.lower(element))),
      noOthers,
    );
  const [argument] = args;
  const length = source.lower(argument);
  const { index, isBelow } = lengthInVector(builder, numberOf(builder, length, true));
  const ordinary = () => builder.emitCoerceToExternref(source.makeOrdinary(boxed(builder, length)));
  return make([], (made) => {
    const fill = () => {
      const last = builder.emitBinary("i32.sub", index, word(builder, 1), I32);
      when(builder, index, () => setElement(builder, elements, made, last, hole()));
      return noOthers();
    };
    return builder.emitIfElseValue(isBelow, fill, ordinary, CARRIER);
  });
}
