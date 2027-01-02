// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9045) A reassigned local or parameter whose every value has one type by the facts keeps that type in its slot: a
 * number, a Boolean or the reference to an instance. Its reads give, and its writes take, a site's value
 * (`sealed-values.ts`), so an instance that a loop steps through is neither boxed nor cast.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { returnsCallOf } from "../../shared/function-returns.js";
import { asVal, irDynamic } from "../core/types.js";
import type { IrValueId } from "../core/nodes.js";
import type { IrFunctionBuilder } from "../builder.js";
import { enclosingFunctionBody } from "../functions/function-declaration-values.js";
import { inPlaceCall } from "../functions/in-place-callback.js";
import type { SealedArrayCall, SealedView } from "./sealed-facts.js";
import type { SealedShapes, SlotStorage } from "./sealed-shapes.js";
import {
  emptyContent,
  fromContent,
  intoContent,
  noteOptionalNumber,
  referenceStorage,
  undefinedTest,
  valueType,
} from "./sealed-values.js";

/** What the slot of `local` holds, or undefined where it holds what the lowering gives it. */
export function localStorage(
  local: ts.VariableDeclaration | ts.BindingElement,
  facts: SealedView,
  { storageOf }: SealedShapes,
): SlotStorage | undefined {
  if (!api.isVariableDeclaration(local) || !api.isIdentifier(local.name) || local.type || !isInPlainFrame(local))
    return undefined;
  const storage = typed(storageOf(facts.typeOfLocal(local)));
  // `undefined` would be a new instance here, for a name that mostly gets its value later.
  const isCostly = !local.initializer && storage?.kind === "reference" && storage.absent === "both";
  return isCostly ? undefined : storage;
}

/**
 * What holds the value that the arms of `expr` join in, or undefined where that is the dynamic value. `undefined` beside
 * null would be a new instance, and a call that is returned from there would need its frame to change its result.
 */
export function joinStorage(
  expr: ts.Expression,
  { typeOf }: SealedView,
  { storageOf }: SealedShapes,
): SlotStorage | undefined {
  if (!isInPlainFrame(expr) || returnsCallOf(expr)) return undefined;
  const storage = typed(storageOf(typeOf(expr)));
  return storage?.kind === "reference" && storage.absent === "both" ? undefined : storage;
}

/** The frame of an async function or a generator keeps its slots in the types it knows. */
const hasOwnFrame = (fn: ts.SignatureDeclaration): boolean =>
  (fn as ts.FunctionLikeDeclaration).asteriskToken !== undefined ||
  api.getModifiers(fn as ts.MethodDeclaration)?.length! > 0;

/** (#10780) What may run in place of its call has the frame around that. */
const isInPlainFrame = (node: ts.Node): boolean => {
  const fn = api.findAncestor(node, api.isFunctionLike);
  return fn !== undefined && !hasOwnFrame(fn) && (inPlaceCall(fn) === undefined || isInPlainFrame(fn.parent));
};

/** (#10780) What holds the answer of a function that `call`, a method of a proven array, runs for the elements. */
export function answerStorage(
  call: ts.CallExpression,
  { answer }: SealedArrayCall,
  { storageOf }: SealedShapes,
): SlotStorage | undefined {
  const storage = typed(storageOf(answer));
  return storage?.kind === "reference" && !isInPlainFrame(call) ? undefined : storage;
}

/** A string or a dynamic value has a representation of its own already. */
export const typed = (storage: SlotStorage): SlotStorage | undefined =>
  storage.kind === "string" || storage.kind === "dynamic" ? undefined : storage;

/** Declares the slot of the name, which `place` gives its first value. The result is the name's binding. */
function declareSlot(
  builder: IrFunctionBuilder,
  name: string,
  content: SlotStorage,
  place: (slotIndex: number) => void,
) {
  const { type } = content;
  const typeRef = type.kind === "val" ? type.typeRef : undefined;
  const slotIndex = builder.declareSlot(name, asVal(type)!, typeRef && { typeRef });
  place(slotIndex);
  return { kind: "slot", slotIndex, type: valueType(content), content } as const;
}

export const declareSealedLocal = (builder: IrFunctionBuilder, name: string, content: SlotStorage, value: IrValueId) =>
  declareSlot(builder, name, content, (slotIndex) => writeSealedLocal(builder, slotIndex, content, value));

/** The binding of a parameter that `content` holds: a slot of its own where the code writes it. */
export function bindParameter(
  builder: IrFunctionBuilder,
  name: string,
  content: SlotStorage,
  value: IrValueId,
  isWritten: boolean,
) {
  if (isWritten) return declareSealedLocal(builder, name, content, value);
  const held = intoContent(builder, value, content);
  // The box of a number that arrives in one serves every use that takes a general value.
  const read =
    content.kind === "optional-f64"
      ? noteOptionalNumber(builder, value, held, content)
      : fromContent(builder, held, content);
  return { kind: "local", value: read, type: builder.typeOf(read) } as const;
}

/** A value, and what a slot for it holds. */
interface StoredValue {
  readonly value: IrValueId;
  readonly storage: SlotStorage;
}

/**
 * (#9547) A parameter that arrives as `given`, once its default is taken; `storage` holds it then. `lowerDynamicDefault`
 * does this for a dynamic value, where neither the test nor the slot depends on a proven type.
 */
export function orDefault(
  builder: IrFunctionBuilder,
  given: StoredValue,
  storage: SlotStorage,
  makeDefault: () => IrValueId,
): StoredValue {
  const isMissing = undefinedTest(builder, given.value, given.storage);
  const passed = (): IrValueId => intoContent(builder, given.value, storage);
  const taken = (): IrValueId => intoContent(builder, makeDefault(), storage);
  const content = isMissing === undefined ? passed() : builder.emitIfElseValue(isMissing, taken, passed, storage.type);
  return { value: fromContent(builder, content, storage), storage };
}

/** The slot of a `var` without an initializer: empty, which is `undefined` where the program can see it. */
export const declareEmptyLocal = (
  builder: IrFunctionBuilder,
  name: string,
  content: SlotStorage,
  place: (initialize: () => void) => void,
) =>
  declareSlot(builder, name, content, (slotIndex) =>
    place(() => builder.emitSlotWrite(slotIndex, emptyContent(builder, content))),
  );

export const readSealedLocal = (builder: IrFunctionBuilder, slotIndex: number, content: SlotStorage): IrValueId =>
  fromContent(builder, builder.emitSlotReadAs(slotIndex, content.type), content);

export const writeSealedLocal = (
  builder: IrFunctionBuilder,
  slotIndex: number,
  content: SlotStorage,
  value: IrValueId,
): void => builder.emitSlotWrite(slotIndex, intoContent(builder, value, content));

/** (#9698) Puts a dynamic value in a slot and gives its reads. One made of a reference to an instance stays that. */
export function keepDynamic(builder: IrFunctionBuilder, name: string, value: IrValueId): () => IrValueId {
  const content = referenceStorage(builder, value);
  if (content) {
    const { slotIndex } = declareSealedLocal(builder, name, content, value);
    return () => readSealedLocal(builder, slotIndex, content);
  }
  const slotIndex = builder.declareSlot(name, { kind: "externref" });
  builder.emitSlotWrite(slotIndex, value);
  return () => builder.emitSlotReadAs(slotIndex, irDynamic());
}

/**
 * (#9115) What the parameter holds, where the facts give it a type of its own. One with a default gets its value from the
 * code of the entry, and one that a function inside shares lives in the cell that function knows.
 */
export function parameterStorage(
  parameter: ts.ParameterDeclaration,
  { typeOfLocal }: SealedView,
  { storageOf }: SealedShapes,
): SlotStorage | undefined {
  const { name, initializer, dotDotDotToken, type } = parameter;
  // The parameters of a function inside another one are given `any`, which says nothing. Nor does a written one.
  const isAnnotated = type !== undefined && type.kind !== api.SyntaxKind.AnyKeyword;
  if (!api.isIdentifier(name) || initializer || dotDotDotToken || isAnnotated || !isInPlainFrame(parameter))
    return undefined;
  const storage = typed(storageOf(typeOfLocal(parameter)));
  // The dynamic value of a Boolean is no allocation, and most uses take that.
  return storage?.kind === "boolean" ? undefined : storage;
}

/**
 * (#9115) What the storage of a `var` that the entry of `body` binds holds: undefined until its first store. A cell has
 * no reference to a struct. `name` can be a function of `body` that hides a `var` around it.
 */
export function hoistedVarStorage(
  name: string,
  body: ts.Block,
  place: "cell" | "slot",
  checker: ts.TypeChecker,
  { typeOfLocal }: SealedView,
  { storageOf }: SealedShapes,
): SlotStorage | undefined {
  const declarations = checker.resolveName(name, body, api.SymbolFlags.Variable, false)?.declarations ?? [];
  const isVar = (each: ts.Declaration): each is ts.VariableDeclaration =>
    api.isVariableDeclaration(each) &&
    api.isIdentifier(each.name) &&
    !each.type &&
    enclosingFunctionBody(each) === body;
  if (declarations.length === 0 || !declarations.every(isVar) || !isInPlainFrame(body)) return undefined;
  const type = typeOfLocal(declarations[0]!);
  // Where null is a value too, undefined would be an instance of its own.
  if (type.nullable === "null" || type.nullable === "both") return undefined;
  const storage = storageOf({ ...type, nullable: "undefined" });
  return storage.kind === "optional-f64" || (storage.kind === "reference" && place === "slot") ? storage : undefined;
}
