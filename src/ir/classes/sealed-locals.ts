// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9045) A reassigned local or parameter whose every value has one type by the facts keeps that type in its slot: a
 * number, a Boolean or the reference to an instance. Its reads give, and its writes take, a site's value
 * (`sealed-values.ts`), so an instance that a loop steps through is neither boxed nor cast.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { asVal } from "../core/types.js";
import type { IrValueId } from "../core/nodes.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { SealedFacts } from "./sealed-facts.js";
import type { SealedShapes, SlotStorage } from "./sealed-shapes.js";
import { fromContent, intoContent, valueType } from "./sealed-values.js";

/** What the slot of `local` holds, or undefined where it holds what the lowering gives it. */
export function localStorage(
  local: ts.VariableDeclaration | ts.BindingElement,
  facts: SealedFacts,
  { storageOf }: SealedShapes,
): SlotStorage | undefined {
  if (!api.isVariableDeclaration(local) || !api.isIdentifier(local.name) || local.type || !local.initializer)
    return undefined;
  const fn = api.findAncestor(local, api.isFunctionLike) as ts.FunctionLikeDeclaration | undefined;
  // The frame of an async function or a generator keeps its slots in the types it knows.
  if (!fn || fn.asteriskToken || fn.modifiers?.length) return undefined;
  return typed(storageOf(facts.typeOfLocal(local)));
}

/** A string or a dynamic value has a representation of its own already. */
export const typed = (storage: SlotStorage): SlotStorage | undefined =>
  storage.kind === "string" || storage.kind === "dynamic" ? undefined : storage;

/** Declares the slot of the name and stores its first value. The result is the name's binding. */
export function declareSealedLocal(builder: IrFunctionBuilder, name: string, content: SlotStorage, value: IrValueId) {
  const { type } = content;
  const typeRef = type.kind === "val" ? type.typeRef : undefined;
  const slotIndex = builder.declareSlot(name, asVal(type)!, typeRef && { typeRef });
  writeSealedLocal(builder, slotIndex, content, value);
  return { kind: "slot", slotIndex, type: valueType(content), content } as const;
}

export const readSealedLocal = (builder: IrFunctionBuilder, slotIndex: number, content: SlotStorage): IrValueId =>
  fromContent(builder, builder.emitSlotReadAs(slotIndex, content.type), content);

export const writeSealedLocal = (
  builder: IrFunctionBuilder,
  slotIndex: number,
  content: SlotStorage,
  value: IrValueId,
): void => builder.emitSlotWrite(slotIndex, intoContent(builder, value, content));
