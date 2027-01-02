// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10187) The prototype of a struct, and the object with what the struct has no place for (`indexed-instances.ts`).
 *
 * The first store of an element makes an ordinary object that holds them, inherits from the prototype and takes the
 * prototype's place in the struct.
 */
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { HOLDS_ELEMENTS } from "../analysis/object-flow/sealed-layouts.js";
import type { IrValueId } from "../core/nodes.js";
import { type IrClassShape, irDynamic, PROTOTYPE_SLOT } from "../core/types.js";
import { namedKey } from "../dynamic/named-keys.js";
import { NON_ENUMERABLE_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { propertySlot } from "../../shared/contracts/property-slots.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { when } from "./proven-array-forms.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import type { SealedShape, SealedShapes } from "./sealed-shapes.js";
import { boxed, fromContent, instanceOf, isInstance } from "./sealed-values.js";

export const prototypeOfInstance = (builder: IrFunctionBuilder, instance: IrValueId, header: IrClassShape): IrValueId =>
  builder.emitBox(builder.emitClassGet(instance, PROTOTYPE_SLOT, header.fields[0]!.type), irDynamic());

export const prototypeSlot = (builder: IrFunctionBuilder, value: IrValueId, header: IrClassShape): IrValueId =>
  prototypeOfInstance(builder, instanceOf(builder, value, header), header);

/** The prototype of an instance, and any other value itself: what the lookup of a key finds that no instance has. */
export const prototypeOr = (builder: IrFunctionBuilder, value: IrValueId, header: IrClassShape): IrValueId =>
  builder.emitIfElseValue(
    builder.emitClassInstanceOf(value, header),
    () => prototypeSlot(builder, value, header),
    () => value,
    irDynamic(),
  );

/** A new ordinary object with this prototype. */
export const inheritingFrom = (builder: IrFunctionBuilder, prototype: IrValueId): IrValueId =>
  builder.emitCall(
    irIntrinsicFuncRef("js.object.create-with-prototype"),
    [builder.emitCoerceToExternref(prototype)],
    irDynamic(),
  )!;

/** Whether `above`, what the struct has for its prototype, holds elements. */
export const isHolder = (builder: IrFunctionBuilder, above: IrValueId): IrValueId =>
  builder.emitDynTruthy(builder.emitDynMemberGet(above, namedKey(builder, HOLDS_ELEMENTS)));

/** The object that holds the elements of an instance of one of the `makers`, or any other `receiver` itself. */
export const holderOr = (
  builder: IrFunctionBuilder,
  receiver: IrValueId,
  shapes: SealedShapes,
  makers: readonly SealedConstructor[],
): IrValueId =>
  builder.emitIfElseValue(
    builder.emitClassInstanceOf(receiver, shapes.header),
    () => {
      const holder = holderIn(builder, receiver, shapes.header);
      for (const maker of makers) {
        const { late } = maker.layout;
        if (late !== undefined) noteLate(builder, receiver, holder, late, shapes.of.get(maker)!);
      }
      return holder;
    },
    () => receiver,
    irDynamic(),
  );

function holderIn(builder: IrFunctionBuilder, instance: IrValueId, header: IrClassShape): IrValueId {
  const above = prototypeSlot(builder, instance, header);
  return builder.emitIfElseValue(
    isHolder(builder, above),
    () => above,
    () => {
      // Every prototype is an ordinary object (`isPlainBelow`).
      const holder = inheritingFrom(builder, above);
      const object = builder.emitCoerceToExternref(holder);
      const mark = builder.emitCoerceToExternref(namedKey(builder, HOLDS_ELEMENTS));
      builder.emitClassSet(instanceOf(builder, instance, header), PROTOTYPE_SLOT, object);
      emitDefineDataProperty(builder, object, mark, mark, NON_ENUMERABLE_DATA_DESCRIPTOR);
      return holder;
    },
    irDynamic(),
  );
}

/** What is in the slot of an instance, as a dynamic value. */
export const contentOf = (
  builder: IrFunctionBuilder,
  value: IrValueId,
  key: string,
  { shape, slots }: SealedShape,
): IrValueId => {
  const { storage } = slots.get(key)!;
  const content = builder.emitClassGet(instanceOf(builder, value, shape), propertySlot(key), storage.type);
  return boxed(builder, fromContent(builder, content, storage));
};

/**
 * (#10886) The console shows the properties in the order in which the instance got them. So where the one in the slot
 * `late` is there by now, the holder gets one of that name before it gets the next one. Nothing reads its value.
 */
function noteLate(
  builder: IrFunctionBuilder,
  instance: IrValueId,
  holder: IrValueId,
  late: string,
  shape: SealedShape,
): void {
  when(builder, isInstance(builder, instance, shape.shape), () => {
    const key = namedKey(builder, late);
    const content = contentOf(builder, instance, late, shape);
    const isNew = builder.emitDynEq(content, builder.emitDynMemberGet(holder, key), { loose: false, negate: true });
    when(builder, isNew, () => builder.emitDynMemberSet(holder, key, content, false));
  });
}
