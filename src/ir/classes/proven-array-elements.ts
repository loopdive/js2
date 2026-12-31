// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9115, #9151, #9480) What a proven array (`proven-array-forms.ts`) holds for each element, in its vector or alone.
 *
 * - An array of numbers holds an f64, and `HOLE_F64_BITS` for undefined and for a hole. (#9480) A fixed one of int32 has
 *   neither. Outside it, both kinds of element are the same.
 * - Every other array holds the dynamic value, and null for undefined and for a hole, because that is what a vector
 *   starts with. The value null itself is the dynamic undefined there. So the reference to an instance goes in and out
 *   as it is.
 */
import type { FieldType } from "../analysis/object-flow/sealed-layouts.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic, type IrType } from "../core/types.js";
import { irVecElemSetSymbol } from "../core/vector-runtime.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { emitF64IsHole } from "../numeric/f64-undefined-marker.js";
import type { SealedArray } from "./sealed-facts.js";
import { ELEMENT_TYPES, F64, I32, OPTIONAL_NUMBER, type ReferenceStorage, type SealedShapes } from "./sealed-shapes.js";
import {
  boxed,
  emitNull,
  emptyContent,
  fromContent,
  intoContent,
  fromReference,
  referenceIn,
} from "./sealed-values.js";

/** How a site's value becomes the content of an element, and how the vector holds that. */
export interface ArrayElements {
  /** That of an element in the vector. */
  readonly type: IrType;
  /** What an element is outside the vector until a site gets it. */
  readonly content: IrType;
  readonly hole: () => IrValueId;
  readonly isHole: (content: IrValueId) => IrValueId;
  readonly into: (value: IrValueId) => IrValueId;
  readonly from: (content: IrValueId) => IrValueId;
  readonly stored: (content: IrValueId) => IrValueId;
  readonly loaded: (element: IrValueId) => IrValueId;
}

/** What each kind of element supplies; the type in the vector goes by the kind (`ELEMENT_TYPES`). */
type ElementConversions = Omit<ArrayElements, "type">;

const same = (value: IrValueId): IrValueId => value;

const numbers = (builder: IrFunctionBuilder): ElementConversions => ({
  content: F64,
  hole: () => emptyContent(builder, OPTIONAL_NUMBER),
  isHole: (content) => emitF64IsHole(builder, content),
  into: (value) => intoContent(builder, value, OPTIONAL_NUMBER),
  from: (content) => fromContent(builder, content, OPTIONAL_NUMBER),
  stored: same,
  loaded: same,
});

const int32s = (builder: IrFunctionBuilder): ElementConversions => ({
  ...numbers(builder),
  stored: (content) => builder.emitUnary("i32.trunc_sat_f64_s", content, I32),
  loaded: (element) => builder.emitUnary("f64.convert_i32_s", element, F64),
});

/** Whether every value of the type is a number, a Boolean or a string. */
const isPresent = (type: IrType): boolean =>
  type.kind === "string" || (type.kind === "val" && (type.val.kind === "f64" || type.val.kind === "i32"));

/** `null` and `undefined` change places. */
function values(builder: IrFunctionBuilder, element: FieldType, { storageOf }: SealedShapes): ElementConversions {
  const holdsNull = element.nullable === "null" || element.nullable === "both";
  const storage = storageOf({ ...element, nullable: holdsNull ? "both" : "undefined" });
  const ofNull = () => emitNull(builder);
  const ofUndefined = () => builder.emitDynUndefined();
  const where = (value: IrValueId, tag: typeof JS_TAG_IDS.Null, then: () => IrValueId, orElse: () => IrValueId) =>
    builder.emitIfElseValue(builder.emitTagTest(value, tag), then, orElse, irDynamic());
  /** The test for an instance comes first. The cast of what is neither that nor null traps. */
  const referenceOf = (content: IrValueId, { type, target }: ReferenceStorage): IrValueId => {
    const cast = () => builder.emitFrameHeld(content, type);
    if (!holdsNull) return cast();
    const isInstance = () => builder.emitClassInstanceOf(content, target().shape);
    const none = () => builder.emitConst({ kind: "null", ty: type }, type);
    const nothing = () => builder.emitIfElseValue(builder.emitTagTest(content, JS_TAG_IDS.Undefined), none, cast, type);
    const present = () => builder.emitIfElseValue(isInstance(), cast, nothing, type);
    const absent = () => emptyContent(builder, storage);
    return builder.emitIfElseValue(builder.emitTagTest(content, JS_TAG_IDS.Null), absent, present, type);
  };
  return {
    content: irDynamic(),
    hole: ofNull,
    isHole: (content) => builder.emitTagTest(content, JS_TAG_IDS.Null),
    into(value) {
      const reference = referenceIn(builder, value);
      if (reference !== undefined) return builder.emitBox(reference, irDynamic());
      const known = fromReference(builder, value, {
        null: ofUndefined,
        undefined: ofNull,
        instance: (content) => builder.emitBox(content, irDynamic()),
      });
      if (known !== undefined) return known;
      const dynamic = boxed(builder, value);
      if (isPresent(builder.typeOf(builder.boxOperand(value) ?? value))) return dynamic;
      const defined = () => (holdsNull ? where(dynamic, JS_TAG_IDS.Null, ofUndefined, () => dynamic) : dynamic);
      return where(dynamic, JS_TAG_IDS.Undefined, ofNull, defined);
    },
    from(content) {
      if (storage.kind === "reference") return fromContent(builder, referenceOf(content, storage), storage);
      const present = () => (holdsNull ? where(content, JS_TAG_IDS.Undefined, ofNull, () => content) : content);
      return where(content, JS_TAG_IDS.Null, ofUndefined, present);
    },
    stored: (content) => builder.emitCoerceToExternref(content),
    loaded: (element) => builder.emitBox(element, irDynamic()),
  };
}

export function arrayElements(
  builder: IrFunctionBuilder,
  { elements, element }: SealedArray,
  shapes: SealedShapes,
): ArrayElements {
  const type = ELEMENT_TYPES[elements];
  if (elements === "value") return { type, ...values(builder, element, shapes) };
  return { type, ...(elements === "int32" ? int32s : numbers)(builder) };
}

/** Grows the vector where it has no such index yet. */
export const setElement = (
  builder: IrFunctionBuilder,
  { type, stored }: ArrayElements,
  vector: IrValueId,
  index: IrValueId,
  content: IrValueId,
): void => void builder.emitCall(irIntrinsicFuncRef(irVecElemSetSymbol(type)), [vector, index, stored(content)], null);
