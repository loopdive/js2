// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7773) The receiver and key of a dynamic member access as the AST producer lowers them onto the carrier: a raw
// externref or a closure receiver boxed, a module vec as the carrier's object, and the proven `Symbol.iterator` key
// in its native Symbol representation (`isolatedSymbolBinding`).

import { outermostParenthesized, stripParens } from "../../shared/binding-writes.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { IrFromAstResolver, ScopeBinding } from "../from-ast.js";
import {
  createsFunctionObjects,
  isFunctionObjectValue,
  primitiveReceiverType,
  primitiveRealmMethodCall,
} from "../functions/function-object-lowering.js";
import { asVal, irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { WELL_KNOWN_SYMBOL_IDS } from "../../runtime/contracts/well-known-symbols.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { ts } from "../../ts-api.js";

/** Only a direct property-key use keeps the native Symbol out of the general JS value carrier. */
export function iteratorKeyReceiver(key: ts.Expression): ts.Identifier | undefined {
  const access = stripParens(key);
  if (!ts.isPropertyAccessExpression(access) || access.questionDotToken || access.name.text !== "iterator")
    return undefined;
  const receiver = stripParens(access.expression);
  return ts.isIdentifier(receiver) && receiver.text === "Symbol" ? receiver : undefined;
}

/** Uses of the primordial constructor that cannot expose any other Symbol protocol. */
export function isIteratorKeyOrTypeof(receiver: ts.Identifier): boolean {
  const use = outermostParenthesized(receiver);
  if (ts.isTypeOfExpression(use.parent)) return use.parent.expression === use;
  if (!ts.isPropertyAccessExpression(use.parent) || use.parent.expression !== use) return false;
  const key = outermostParenthesized(use.parent);
  const access = key.parent;
  if (!ts.isElementAccessExpression(access) || access.questionDotToken || access.argumentExpression !== key)
    return false;
  return iteratorKeyReceiver(key) === receiver;
}

interface MemberKeyContext {
  readonly builder: IrFunctionBuilder;
  readonly scope: ReadonlyMap<string, ScopeBinding>;
  readonly resolver?: Pick<IrFromAstResolver, "isolatedSymbolBinding" | "stringIsExternref" | "createsFunctionObjects">;
}

/** (#7106 S1c, #7354 O3) A raw externref receiver, which a member read or write boxes onto the dynamic carrier. */
export function isRawExternrefReceiver(recvType: IrType, cx: Pick<MemberKeyContext, "resolver">): boolean {
  return asVal(recvType)?.kind === "externref" && cx.resolver?.stringIsExternref?.() !== true;
}

/** A member access's receiver on the dynamic carrier where it is a raw externref ({@link isRawExternrefReceiver}). */
export function carrierReceiver(recv: IrValueId, cx: MemberKeyContext): IrValueId {
  return isRawExternrefReceiver(cx.builder.typeOf(recv), cx) ? cx.builder.emitBox(recv, irDynamic()) : recv;
}

/** (#7839, #7928) `recv[index]` through the dynamic reader, the f64 index boxed as a Number key. */
export function dynamicIndexRead(builder: IrFunctionBuilder, recv: IrValueId, index: IrValueId): IrValueId {
  return builder.emitDynMemberGet(recv, builder.emitBox(index, irDynamic(JS_TAG_IDS.NumberF64)));
}

/** `recv.<propName>` through the dynamic reader, the name boxed as a string key. */
export function dynamicNamedPropertyRead(
  recv: IrValueId,
  propName: string,
  { builder }: Pick<MemberKeyContext, "builder">,
): IrValueId {
  const key = builder.emitBox(builder.emitStringConst(propName), irDynamic(JS_TAG_IDS.String));
  return builder.emitDynMemberGet(recv, key);
}

function preparedIteratorKey(expr: ts.Expression, cx: MemberKeyContext): boolean {
  const symbol = iteratorKeyReceiver(expr);
  return symbol !== undefined && !cx.scope.has(symbol.text) && cx.resolver?.isolatedSymbolBinding?.(symbol) === true;
}

/**
 * An element access's receiver that takes the dynamic member path: a dynamic value, a raw externref, (#8344) a
 * function object, or a closure whose key is the proven `Symbol.iterator`.
 */
export function dynamicElementReceiver(type: IrType, key: ts.Expression, cx: MemberKeyContext): boolean {
  return (
    type.kind === "dynamic" ||
    isRawExternrefReceiver(type, cx) ||
    isFunctionObjectValue(type, cx.resolver) ||
    (type.kind === "closure" && preparedIteratorKey(key, cx))
  );
}

/** What the carrier-route predicates read: the lane, the string representation and the static types. */
type CarrierRouteContext = {
  readonly checker?: ts.TypeChecker;
  readonly resolver?: Pick<
    IrFromAstResolver,
    "createsFunctionObjects" | "stringIsExternref" | "preparedAsyncNumberToStringTarget"
  >;
};

/**
 * (#7106 S1c, #8266) A member access whose receiver is boxed onto the carrier: a raw externref (a catch binding, an
 * open carrier), (#8344) a function object, or a primitive the access admits (`primitive`). The raw externref is boxed
 * on every lane, as the read has done since #7106 S1c, so the JS-host output stays as it was; a primitive only on the
 * Prepared lane, whose realm holds the wrapper prototypes.
 */
function boxesReceiverOntoCarrier(receiverType: IrType, cx: CarrierRouteContext, primitive: () => boolean): boolean {
  return (
    isRawExternrefReceiver(receiverType, cx) ||
    isFunctionObjectValue(receiverType, cx.resolver) ||
    (createsFunctionObjects(cx.resolver) && primitive())
  );
}

/**
 * The dynamic call protocol evaluates the receiver, reads its current property, then evaluates the arguments. On this
 * lane a dynamic or carrier-boxed ({@link boxesReceiverOntoCarrier}) receiver's method call takes it. The
 * planners know only the primitive arm (`primitiveRealmMethodCall`), the one a source type decides. A `toString` the
 * native async family certified keeps that family's own number format.
 */
export function usesCarrierMethodCall(
  access: ts.PropertyAccessExpression,
  cx: CarrierRouteContext,
  receiverType: IrType,
): boolean {
  const { parent } = access;
  if (ts.isCallExpression(parent) && cx.resolver?.preparedAsyncNumberToStringTarget?.(parent)) return false;
  return (
    createsFunctionObjects(cx.resolver) &&
    (receiverType.kind === "dynamic" ||
      boxesReceiverOntoCarrier(receiverType, cx, () => primitiveRealmMethodCall(access, cx.checker, receiverType)))
  );
}

/** A member read (`recv.k`, `recv[k]`) the dynamic reader takes with its receiver carrier-boxed. */
export function usesCarrierMemberRead(receiver: ts.Expression, receiverType: IrType, cx: CarrierRouteContext): boolean {
  const { checker } = cx;
  return boxesReceiverOntoCarrier(
    receiverType,
    cx,
    () => checker !== undefined && primitiveReceiverType(receiver, checker) !== undefined,
  );
}

/** The proven iterator key reaches the object kernel in its native Symbol representation. */
export function emitIteratorKey(expr: ts.Expression, cx: MemberKeyContext): IrValueId | undefined {
  return preparedIteratorKey(expr, cx)
    ? cx.builder.emitCall(
        irIntrinsicFuncRef("js.object.well-known-symbol"),
        [cx.builder.emitConst({ kind: "i32", value: WELL_KNOWN_SYMBOL_IDS.iterator }, irVal({ kind: "i32" }))],
        irDynamic(),
      )!
    : undefined;
}

/**
 * (#7292) A vec read from its script-var module slot: its uses are certified
 * (`module-binding-vec.ts`), so its expando and element reads take the
 * dynamic carrier. A function-local vec keeps the vec-only paths.
 */
export function isScriptVarVec(receiver: ts.Expression, cx: MemberKeyContext): boolean {
  const root = stripParens(receiver);
  const binding = ts.isIdentifier(root) ? cx.scope.get(root.text) : undefined;
  return binding?.kind === "moduleGlobal" && binding.type.kind === "vec";
}

/** (#7292) A vec as the dynamic carrier's object: the array legacy reads through the same carrier. */
export function boxVecToDynamic(recv: IrValueId, cx: MemberKeyContext): IrValueId {
  return cx.builder.emitBox(recv, irDynamic(JS_TAG_IDS.Object));
}
