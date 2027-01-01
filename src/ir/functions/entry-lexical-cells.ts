// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8477) The cells of the lexical bindings a block's entry makes (`entry-lexicals.ts`), on the Prepared lane. A binding
 * that may be used before its declaration ran has a second cell that says whether it did; each read and write asks it
 * and throws a ReferenceError (§9.1.1.1.5, §9.1.1.1.6). Closures capture both.
 */
import { isBroughtIn } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import type { LexicalDeclaration } from "../analysis/object-flow/first-store.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrFromAstResolver, ScopeBinding } from "../from-ast.js";
import { readSealedLocal, writeSealedLocal } from "../classes/sealed-locals.js";
import { fromContent, intoContent } from "../classes/sealed-values.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irDynamic, type IrType, type IrValueId, irVal } from "../nodes.js";
import { BOOLEAN } from "../program/dynamic-value-types.js";
import { emitBindingReferenceError, emitThrowNativeError } from "../realm/throw-reference-error.js";
import type { CaptureCellContext, LaneContext } from "./closure-captures.js";
import { declaringList, entryLexicals, type LexicalList } from "./entry-lexicals.js";
import { onPreparedDynamicLane } from "./function-object-lowering.js";
import { asStoredNumber } from "./stores-into-proven.js";

/** What a cell binding made at a block's entry knows of its declaration. */
export interface EntryCell {
  /** The declaration that initializes it, in the function that owns the binding. */
  readonly declaration?: ts.Node;
  /** The cell that is 1 once the declaration ran; absent where nothing can come before it. */
  readonly initialized?: IrValueId;
}

export type LocalBinding = Extract<ScopeBinding, { kind: "local" }>;
export type CellBinding = LocalBinding & { readonly type: Extract<IrType, { kind: "boxed" }> };
export type SlotBinding = Extract<ScopeBinding, { kind: "slot" }>;

export const isCell = (binding: ScopeBinding): binding is CellBinding =>
  binding.kind === "local" && binding.type.kind === "boxed";

/** A new cell with the value `first`. */
export const dynamicCell = (first: IrValueId, builder: IrFunctionBuilder): CellBinding => ({
  kind: "local",
  value: builder.emitRefCellNew(first, irDynamic()),
  type: { kind: "boxed", inner: irDynamic() },
});

/** Bind the entry lexicals of `list`, before a function of the list is made. */
export function bindEntryLexicals(list: LexicalList, cx: CaptureCellContext & LaneContext): void {
  if (!cx.checker || !onPreparedDynamicLane(cx.resolver)) return;
  for (const [declaration, { checked }] of entryLexicals(list, cx.checker)) {
    const { name } = declaration;
    if (cx.resolver?.oneRunHome?.(name.text, list)) continue;
    const { entry, ...cell } = bindUninitialized(name.text, checked, cx);
    cx.scope.set(name.text, { ...cell, entry: { declaration, ...entry } });
  }
}

/** Bind `name` to a new cell without a value yet; where it is `checked`, each use of it asks whether it has one. */
export function bindUninitialized(
  name: string,
  checked: boolean,
  { builder, scope }: Pick<CaptureCellContext, "builder" | "scope">,
): CellBinding {
  const binding: CellBinding = {
    ...dynamicCell(builder.emitDynUndefined(JS_TAG_IDS.Undefined), builder),
    ...(checked ? { entry: { initialized: builder.emitRefCellNew(flag(0, builder), BOOLEAN) } } : {}),
  };
  scope.set(name, binding);
  return binding;
}

/**
 * InitializeBinding of the cell binding `name`, for the closures that captured it too. The code that follows does not
 * ask for its initialization, unless it `mayRunFirst`.
 */
export function initializeCell(
  name: string,
  binding: CellBinding,
  first: IrValueId,
  { builder, scope }: Pick<CaptureCellContext, "builder" | "scope">,
  mayRunFirst = false,
): void {
  builder.emitRefCellSet(binding.value, first);
  const { initialized, ...entry } = binding.entry ?? {};
  if (initialized === undefined) return;
  builder.emitRefCellSet(initialized, flag(1, builder));
  if (!mayRunFirst) scope.set(name, { ...binding, entry });
}

/** Bind the cell that says whether `name`'s binding in `scope`, a cell of an enclosing function, is initialized. */
export function bindInitializedCell(name: string, initialized: IrValueId, scope: Map<string, ScopeBinding>): void {
  scope.set(name, { ...(scope.get(name) as CellBinding), entry: { initialized } });
}

/** What stores in a global need. */
interface GlobalStores extends Pick<LaneContext, "checker"> {
  readonly resolver?: Pick<IrFromAstResolver, "oneRunHome" | "sealedSites">;
}

/**
 * Initialize the variable of `declaration` with `value` where it has a global (#10808), or a binding that its block's entry
 * made; answers whether it did.
 */
export function initializeLexical(
  declaration: ts.VariableDeclaration | ts.BindingElement,
  value: () => IrValueId,
  cx: Pick<CaptureCellContext, "builder" | "scope"> & GlobalStores,
): boolean {
  const { name } = declaration as LexicalDeclaration;
  const list = declaringList(declaration);
  const home = list && cx.resolver?.oneRunHome?.(name.text, list);
  if (!home) return initializeEntryLexical(declaration, value, cx);
  cx.builder.emitGlobalSet(home.globalRef, asStoredNumber(value(), home.type, cx, name));
  return true;
}

/** Initialize `declaration`'s binding with `value` where its block's entry made it; answers whether it did. */
export function initializeEntryLexical(
  declaration: ts.VariableDeclaration | ts.BindingElement | ts.ClassDeclaration,
  value: () => IrValueId,
  cx: Pick<CaptureCellContext, "builder" | "scope">,
): boolean {
  const { name } = declaration as LexicalDeclaration;
  const binding = cx.scope.get(name.text);
  if (!binding || !isCell(binding) || binding.entry?.declaration !== declaration) return false;
  // The rest of a Block runs after the declaration; another clause of a switch may not.
  const mayRunFirst = ts.isCaseBlock(declaringList(declaration)!);
  initializeCell(name.text, binding, value(), cx, mayRunFirst);
  return true;
}

/** Read a captured or shared cell, after its initialization check. */
export function readCell(binding: CellBinding, name: string, builder: IrFunctionBuilder): IrValueId {
  requireInitialized(binding, name, builder);
  const held = builder.emitRefCellGet(binding.value, binding.type.inner);
  return binding.content ? fromContent(builder, held, binding.content) : held;
}

/** Write a cell whose initialization a read has checked, or that needs no check. */
export function storeInCell({ value: cell, content }: CellBinding, value: IrValueId, builder: IrFunctionBuilder): void {
  builder.emitRefCellSet(cell, content ? intoContent(builder, value, content) : value);
}

/** The value a slot holds, of the binding's logical type: a number that is kept as an i32 (#3741) widens. */
export function readSlot(
  { slotIndex, content, asType, i32Storage }: SlotBinding,
  builder: IrFunctionBuilder,
): IrValueId {
  if (content) return readSealedLocal(builder, slotIndex, content);
  const held = asType ? builder.emitSlotReadAs(slotIndex, asType) : builder.emitSlotRead(slotIndex);
  return i32Storage ? builder.emitUnary("f64.convert_i32_s", held, irVal({ kind: "f64" })) : held;
}

/** The value of a local, or the cell itself of one that lives there. */
export const readLocal = (binding: LocalBinding | SlotBinding, builder: IrFunctionBuilder): IrValueId =>
  binding.kind === "local" ? binding.value : readSlot(binding, builder);

/** Write the slot of a local whose value fits it. */
export function storeInSlot({ slotIndex, content }: SlotBinding, value: IrValueId, builder: IrFunctionBuilder): void {
  if (content) writeSealedLocal(builder, slotIndex, content, value);
  else builder.emitSlotWrite(slotIndex, value);
}

/** Write a captured or shared cell, after its initialization check. */
export function writeCell(binding: CellBinding, name: string, value: IrValueId, builder: IrFunctionBuilder): void {
  requireInitialized(binding, name, builder);
  storeInCell(binding, value, builder);
}

function requireInitialized({ entry }: CellBinding, name: string, builder: IrFunctionBuilder): void {
  if (entry?.initialized === undefined) return;
  const cond = builder.emitUnary("i32.eqz", builder.emitRefCellGet(entry.initialized, BOOLEAN), BOOLEAN);
  const then = builder.collectBodyInstrs(() =>
    entry.declaration && standsForNoBinding(entry.declaration)
      ? emitThrowNativeError(builder, "ReferenceError", `${name} is not defined`)
      : emitBindingReferenceError(builder, name, true),
  );
  builder.emitIfStmt({ cond, then, else: [] });
}

/** (#9259) A `let` that `eval-name-places.ts` wrote for a name that is unresolvable until an eval declares it. */
const standsForNoBinding = (declaration: ts.Node): boolean =>
  ts.isVariableDeclaration(declaration) &&
  !declaration.initializer &&
  isBroughtIn(declaration.getSourceFile(), declaration.getStart());

const flag = (value: number, builder: IrFunctionBuilder): IrValueId =>
  builder.emitConst({ kind: "i32", value }, BOOLEAN);
