// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9115, #9151) What the vector of a proven array (`proven-array-sites.ts`) holds for each element.
 *
 * - An array of numbers holds an f64, and `HOLE_F64_BITS` for undefined and for a hole.
 * - Every other array holds the dynamic value, and null for undefined and for a hole, because that is what a vector
 *   starts with. The value null itself is the dynamic undefined there. So the reference to an instance goes in and out
 *   as it is.
 */
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic, type IrType, irVal, irVec } from "../core/types.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import type { FieldType } from "../analysis/object-flow/sealed-layouts.js";
import type { SealedArray } from "./sealed-facts.js";
import { F64, OPTIONAL_NUMBER, type ReferenceStorage, type SealedShapes } from "./sealed-shapes.js";
import { boxed, emptyContent, fromContent, intoContent, fromReference, referenceIn } from "./sealed-values.js";

/** How a site's value becomes the content of an element, and how the vector holds that. */
export interface ArrayElements {
  /** The vector's, and the type of an element in it. */
  readonly vector: IrType;
  readonly type: IrType;
  /** What an element is outside the vector until a site gets it. */
  readonly content: IrType;
  readonly hole: () => IrValueId;
  readonly into: (value: IrValueId) => IrValueId;
  readonly from: (content: IrValueId) => IrValueId;
  readonly stored: (content: IrValueId) => IrValueId;
  readonly loaded: (element: IrValueId) => IrValueId;
}

const same = (value: IrValueId): IrValueId => value;

const numbers = (builder: IrFunctionBuilder): ArrayElements => ({
  vector: irVec(F64),
  type: F64,
  content: F64,
  hole: () => emptyContent(builder, OPTIONAL_NUMBER),
  into: (value) => intoContent(builder, value, OPTIONAL_NUMBER),
  from: (content) => fromContent(builder, content, OPTIONAL_NUMBER),
  stored: same,
  loaded: same,
});

const CARRIER = irVal({ kind: "externref" });

/** Whether every value of the type is a number, a Boolean or a string. */
const isPresent = (type: IrType): boolean =>
  type.kind === "string" || (type.kind === "val" && (type.val.kind === "f64" || type.val.kind === "i32"));

/** `null` and `undefined` change places. */
function values(builder: IrFunctionBuilder, element: FieldType, { storageOf }: SealedShapes): ArrayElements {
  const holdsNull = element.nullable === "null" || element.nullable === "both";
  const storage = storageOf({ ...element, nullable: holdsNull ? "both" : "undefined" });
  const ofNull = () => builder.emitBox(builder.emitConst({ kind: "null", ty: CARRIER }, CARRIER), irDynamic());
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
    vector: irVec(CARRIER),
    type: CARRIER,
    content: irDynamic(),
    hole: ofNull,
    into(value) {
      const reference = referenceIn(builder, value);
      if (reference !== undefined) return builder.emitBox(reference, irDynamic());
      const known = fromReference(builder, value, irDynamic(), {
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

export const arrayElements = (
  builder: IrFunctionBuilder,
  { elements, element }: SealedArray,
  shapes: SealedShapes,
): ArrayElements => (elements === "number" ? numbers(builder) : values(builder, element, shapes));
