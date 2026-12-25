// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7773) The receiver and key of a dynamic member access as the AST producer lowers them onto the carrier: a raw
// externref or a closure receiver boxed, a module vec as the carrier's object, and the proven `Symbol.iterator` key
// in its native Symbol representation (`isolatedSymbolBinding`).

import type { MemberSite } from "../classes/sealed-members.js";
import { outermostParenthesized, stripParens } from "../../shared/binding-writes.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { OperandFamily } from "../analysis/operand-admissibility.js";
import { irOperandFamily } from "../analysis/ir-operand-family.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrFromAstResolver, ScopeBinding } from "../from-ast.js";
import { heldType } from "../functions/closure-captures.js";
import { primitiveRealmMethodCall } from "../functions/function-object-lowering.js";
import { createsFunctionObjects, isFunctionObjectValue, onPreparedDynamicLane } from "../functions/prepared-lane.js";
import { irTypeIsBoolean } from "../core/types.js";
import type { CarrierReference } from "../lowering/reference-forms.js";
import { asVal, irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { WELL_KNOWN_SYMBOL_IDS, wellKnownSymbolId } from "../../runtime/contracts/well-known-symbols.js";
import { REFERENCE_KEY_HELPER } from "../program/dynamic-realm-calls.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { ts } from "../../ts-api.js";

/** Only a direct property-key use keeps the native Symbol out of the general JS value carrier. */
export const iteratorKeyReceiver = (key: ts.Expression): ts.Identifier | undefined =>
  symbolMemberReceiver(key, (name) => name === "iterator");

/** The `Symbol` of a key `Symbol.<name>` whose name `holds`. */
function symbolMemberReceiver(key: ts.Expression, holds: (name: string) => boolean): ts.Identifier | undefined {
  const access = stripParens(key);
  if (!ts.isPropertyAccessExpression(access) || access.questionDotToken || !holds(access.name.text)) return undefined;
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
  readonly resolver?: Pick<
    IrFromAstResolver,
    "isolatedSymbolBinding" | "stringIsExternref" | "createsFunctionObjects" | "resolveModuleBinding"
  >;
}

/** (#7106 S1c, #7354 O3) A raw externref receiver, which a member read or write boxes onto the dynamic carrier. */
export function isRawExternrefReceiver(recvType: IrType, cx: Pick<MemberKeyContext, "resolver">): boolean {
  return asVal(recvType)?.kind === "externref" && cx.resolver?.stringIsExternref?.() !== true;
}

/** (#8778) A number, Boolean or string on the Prepared dynamic lane, where boxing it gives the dynamic value. */
function isLanePrimitive(type: IrType, cx: Pick<MemberKeyContext, "resolver">): boolean {
  return (
    onPreparedDynamicLane(cx.resolver) &&
    (type.kind === "string" || asVal(type)?.kind === "f64" || irTypeIsBoolean(type))
  );
}

/** (#8778) Whether `callee` names a binding that holds a primitive: calling or constructing it is a TypeError. */
export function bindingHoldsPrimitive(callee: ts.Identifier, cx: MemberKeyContext): boolean {
  const binding = cx.scope.get(callee.text);
  const type =
    binding === undefined
      ? cx.resolver?.resolveModuleBinding?.(callee)?.type
      : binding.kind === "moduleGlobal"
        ? binding.type
        : heldType(binding);
  return type !== undefined && isLanePrimitive(type, cx);
}

/** A receiver an access boxes: a raw externref, (#8344) a function object, a primitive ({@link isLanePrimitive}). */
export function isBoxedReceiver(type: IrType, cx: MemberKeyContext): boolean {
  return isRawExternrefReceiver(type, cx) || isFunctionObjectValue(type, cx.resolver) || isLanePrimitive(type, cx);
}

/** A member access's receiver on the dynamic carrier where it is a raw externref ({@link isRawExternrefReceiver}). */
export function carrierReceiver(recv: IrValueId, cx: MemberKeyContext): IrValueId {
  return isRawExternrefReceiver(cx.builder.typeOf(recv), cx) ? cx.builder.emitBox(recv, irDynamic()) : recv;
}

/** (#7839, #7928) `recv[index]` through the dynamic reader, the f64 index boxed as a Number key. */
export function dynamicIndexRead(builder: IrFunctionBuilder, recv: IrValueId, index: IrValueId): IrValueId {
  return builder.emitDynMemberGet(recv, builder.emitBox(index, irDynamic(JS_TAG_IDS.NumberF64)));
}

const PRIMITIVE_KEYS: readonly OperandFamily[] = ["number", "int32", "boolean", "string", "undefined"];

/**
 * (#8577) Whether ToPropertyKey of an element's `key`, lowered as `type`, may run the program's code: not for a
 * primitive, nor for a well-known symbol, whose access needs the key's own definition.
 */
export const keyMayRunCode = (key: ts.Expression, type: IrType): boolean =>
  !PRIMITIVE_KEYS.includes(irOperandFamily(type, key)) &&
  symbolMemberReceiver(key, (name) => wellKnownSymbolId(name) !== undefined) === undefined;

/** The `dyn.member_get` / `dyn.member_set` operands of a member. */
export interface DynamicMember {
  readonly target: IrValueId;
  readonly key: IrValueId;
  /** A failed `[[Set]]` is ignored rather than a TypeError. */
  readonly sloppy: boolean;
  /** (#8577) A reference to the member converts its key, once for the read and the write. */
  readonly convertsKey?: boolean;
  /** (#8948) Instances of sealed constructors reach the access. */
  readonly sealed?: MemberSite;
}

/** (#8948) Whether a store in a sealed instance takes a value of `type` as it is: its slot may hold it without a box. */
const storesPlainField = (type: IrType): boolean =>
  type.kind === "string" || asVal(type)?.kind === "f64" || irTypeIsBoolean(type);

/** The `[[Set]]` of a dynamic member that is only written. It converts the key itself, so nothing does before it. */
export function writeMember(
  builder: IrFunctionBuilder,
  { target, key, sloppy, sealed }: DynamicMember,
  value: IrValueId,
): void {
  if (sealed) sealed.write(builder, target, value, sloppy, key);
  else builder.emitDynMemberSet(target, key, value, sloppy);
}

/** What a store in a sealed instance takes: `value`, or what `box` gives, which is on the carrier, if a slot cannot. */
export const sealedStoreOperand = (builder: IrFunctionBuilder, value: IrValueId, box: () => IrValueId): IrValueId =>
  storesPlainField(builder.typeOf(value)) ? value : box();

/** The same of a `value` as its expression gives it: `box` puts it on the carrier. */
export function storeMember(
  builder: IrFunctionBuilder,
  member: DynamicMember,
  value: IrValueId,
  box: () => IrValueId,
): void {
  writeMember(builder, member, member.sealed ? sealedStoreOperand(builder, value, box) : box());
}

/** A dynamic member as a {@link CarrierReference}: its `[[Get]]` and its `[[Set]]`. */
export function memberReference(builder: IrFunctionBuilder, member: DynamicMember): CarrierReference {
  const { target, sealed } = member;
  if (sealed)
    return {
      read: () => sealed.readDynamic(builder, target, member.key),
      write: (value) => writeMember(builder, member, value),
    };
  const key = member.convertsKey
    ? builder.emitCall(irRuntimeFuncRef(REFERENCE_KEY_HELPER), [target, member.key], irDynamic())!
    : member.key;
  return {
    read: () => builder.emitDynMemberGet(target, key),
    write: (value) => writeMember(builder, { ...member, key }, value),
  };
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
 * An element access's receiver that takes the dynamic member path: a dynamic value, one that is boxed
 * ({@link isBoxedReceiver}), or a closure whose key is the proven `Symbol.iterator`.
 */
export function dynamicElementReceiver(type: IrType, key: ts.Expression, cx: MemberKeyContext): boolean {
  return (
    type.kind === "dynamic" || isBoxedReceiver(type, cx) || (type.kind === "closure" && preparedIteratorKey(key, cx))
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
 * The dynamic call protocol evaluates the receiver, reads its current property, then evaluates the arguments. On this
 * lane the method call of a dynamic value, a raw externref, a function object or a primitive takes it. The planners
 * know only the primitive arm (`primitiveRealmMethodCall`), the one a source type decides. A `toString` the native
 * async family certified keeps that family's own number format.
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
      isRawExternrefReceiver(receiverType, cx) ||
      isFunctionObjectValue(receiverType, cx.resolver) ||
      primitiveRealmMethodCall(access, cx.checker, receiverType))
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
