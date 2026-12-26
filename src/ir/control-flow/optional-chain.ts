// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8587) Optional chains (§13.3.9) over dynamic values. Where the value before a `?.` is `undefined` or `null`, the
// whole rest of the chain is skipped and the chain is `undefined`, so a chain is lowered as one expression: its links in
// evaluation order, everything after a `?.` in the branch that is taken otherwise.
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import type { FrameScope } from "../classes/derived-constructors.js";
import { isPrivateAccess } from "../../shared/private-names.js";
import { privateMember } from "../classes/private-elements.js";
import {
  dynamicMemberRead,
  functionObjectDynamicValue,
  nativeClosureCall,
  type FunctionObjectLoweringHost,
} from "../functions/function-object-lowering.js";
import { irDynamic, type IrInstr, type IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import type { CallableReference } from "../lowering/reference-forms.js";
import { emitNullishTest } from "./logical-select.js";

export interface OptionalChainHost extends FunctionObjectLoweringHost {
  /** The bindings in scope, the records of the classes around the chain among them. */
  readonly scope: FrameScope;
  /** The instructions of `lower`, run under a host of its own because a branch may skip them. */
  readonly lowerSkippableBody: (lower: (cx: OptionalChainHost) => void) => IrInstr[];
  /** (#8901) The Reference of a `super` property, whose object is no expression; `undefined` for any other member. */
  readonly superReference: (member: ts.Expression) => CallableReference | undefined;
}

type MemberLink = ts.PropertyAccessExpression | ts.ElementAccessExpression;
type ChainLink = MemberLink | ts.CallExpression;

const isMemberLink = (node: ts.Node): node is MemberLink =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

/** The optional chain `call` calls as a parenthesized one (`(a?.b)()`): a `?.` in it skips nothing outside it. */
function calledChain(call: ts.Expression): ts.OptionalChain | undefined {
  if (!ts.isCallExpression(call)) return undefined;
  const callee = skipOuterExpressions(call.expression);
  return callee !== call.expression && ts.isOptionalChain(callee) ? callee : undefined;
}

/** An expression this module lowers: a chain, or the call of a parenthesized one. */
export const isChainExpression = (node: ts.Expression): node is ts.OptionalChain | ts.CallExpression =>
  ts.isOptionalChain(node) || calledChain(node) !== undefined;

/**
 * The links of a chain in evaluation order. A call takes its `this` from the member before it, so in `o.m?.()` the
 * member is the first link although the chain begins after it.
 */
function chainLinks(chain: ts.OptionalChain | ts.CallExpression): ChainLink[] {
  if (!ts.isOptionalChain(chain)) return [chain];
  const links: ChainLink[] = [];
  let node: ts.Expression = chain;
  while (ts.isOptionalChain(node)) {
    if (!ts.isNonNullExpression(node)) links.unshift(node);
    node = node.expression;
  }
  const callee = skipOuterExpressions(node);
  return ts.isCallExpression(links[0]!) && isMemberLink(callee) && !ts.isOptionalChain(callee)
    ? [callee, ...links]
    : links;
}

/** The member `link` names on `value`: (#9032) a private name is no property key, but an element of its class. */
function readMember(link: MemberLink, value: IrValueId, cx: OptionalChainHost): IrValueId {
  if (!isPrivateAccess(link) || cx.sealedSites?.member(link)) return dynamicMemberRead(link, value, cx);
  return (
    privateMember(link.name, () => value, cx)?.read() ??
    demoteToLegacy("property-access-unsupported", `ir/from-ast: ${link.name.text} without its class (${cx.funcName})`)
  );
}

/** Told the object the last link of a chain reads its member from, where the chain gets to it. */
type ReceiverSink = (receiver: IrValueId, cx: OptionalChainHost) => void;

/** The value of `links` applied to `value`; `receiver` is the object `value` was read from, for a call. */
function lowerLinks(
  [link, ...rest]: readonly ChainLink[],
  value: IrValueId,
  receiver: IrValueId | undefined,
  cx: OptionalChainHost,
  onReceiver?: ReceiverSink,
): IrValueId {
  if (link === undefined) return value;
  const apply = (host: OptionalChainHost): IrValueId => {
    if (ts.isCallExpression(link)) {
      const called = nativeClosureCall(value, receiver ?? host.builder.emitDynUndefined(), link.arguments, host);
      return lowerLinks(rest, called, undefined, host, onReceiver);
    }
    const object = host.builder.made(value);
    if (rest.length === 0) onReceiver?.(object, host);
    return lowerLinks(rest, readMember(link, object, host), object, host, onReceiver);
  };
  if (link.questionDotToken === undefined) return apply(cx);
  const { builder } = cx;
  const cond = emitNullishTest(builder, value);
  let thenValue!: IrValueId;
  let elseValue!: IrValueId;
  const skipped = builder.collectBodyInstrs(() => {
    thenValue = builder.emitDynUndefined();
  });
  const taken = cx.lowerSkippableBody((host) => {
    elseValue = apply(host);
  });
  return builder.emitIfElse({ cond, then: skipped, thenValue, else: taken, elseValue, resultType: irDynamic() });
}

/**
 * `a?.b`, `a?.[k]`, `a?.()`, `o.m?.()` and every longer chain, on operands of any type; (#9032) and the call of a
 * parenthesized one, whose `this` is the object the inner chain read its last member from (§13.3.6.1), `undefined`
 * where a `?.` skipped that.
 */
export function lowerOptionalChain(
  chain: ts.OptionalChain | ts.CallExpression,
  cx: OptionalChainHost,
  onReceiver?: ReceiverSink,
): IrValueId {
  const links = chainLinks(chain);
  const inner = calledChain(links[0]!);
  if (inner) {
    const receiver = cx.builder.emitRefCellNew(cx.builder.emitDynUndefined(), irDynamic());
    const callee = lowerOptionalChain(inner, cx, (value, host) => host.builder.emitRefCellSet(receiver, value));
    return lowerLinks(links, callee, cx.builder.emitRefCellGet(receiver, irDynamic()), cx, onReceiver);
  }
  const callee = isMemberLink(links[0]!) ? cx.superReference(links[0]) : undefined;
  if (callee) return lowerLinks(links.slice(1), callee.read(), callee.base, cx, onReceiver);
  const base = links[0]!.expression;
  return lowerLinks(links, functionObjectDynamicValue(cx.lowerExpression(base), base, cx), undefined, cx, onReceiver);
}
