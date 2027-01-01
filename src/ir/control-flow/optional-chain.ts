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
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrFunctionBuilder } from "../builder.js";
import {
  dynamicMemberRead,
  dynamicMemberKey,
  functionObjectDynamicValue,
  nativeClosureCall,
  type FunctionObjectLoweringHost,
} from "../functions/function-object-lowering.js";
import { irDynamic, type IrInstr, type IrType, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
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

/** Whether `value`, which `node` lowers to, is what a carrier answered: `undefined` for a missing key. */
export const readsMember = (node: ts.Expression, value: IrValueId, builder: IrFunctionBuilder): boolean =>
  builder.isLastDynamicMemberRead(value) || (ts.isOptionalChain(node) && builder.typeOf(value).kind === "dynamic");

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

/** What a chain does with the member its last link names, and what it answers where a `?.` skips that. */
interface ChainEnd {
  readonly type: IrType;
  readonly skipped: (builder: IrFunctionBuilder) => IrValueId;
  readonly member: (link: MemberLink, object: IrValueId, cx: OptionalChainHost) => IrValueId;
}

const READ: ChainEnd = { type: irDynamic(), skipped: (builder) => builder.emitDynUndefined(), member: readMember };

/** `delete` of a chain (§13.5.1.2): the [[Delete]] `symbol` of the member, or `true` where there is no Reference. */
const deletesMember = (symbol: string): ChainEnd => ({
  type: irBool(),
  skipped: (builder) => builder.emitConst({ kind: "bool", value: true }, irBool()),
  member: (link, object, cx) =>
    cx.builder.emitCall(irRuntimeFuncRef(symbol), [object, dynamicMemberKey(link, cx)], irBool())!,
});

/** The value of `links` applied to `value`; `receiver` is the object `value` was read from, for a call. */
function lowerLinks(
  [link, ...rest]: readonly ChainLink[],
  value: IrValueId,
  receiver: IrValueId | undefined,
  cx: OptionalChainHost,
  end: ChainEnd,
): IrValueId {
  if (link === undefined) return value;
  const apply = (host: OptionalChainHost): IrValueId => {
    if (ts.isCallExpression(link)) {
      const called = nativeClosureCall(value, receiver ?? host.builder.emitDynUndefined(), link.arguments, host);
      return lowerLinks(rest, called, undefined, host, end);
    }
    if (rest.length === 0) return end.member(link, value, host);
    const object = host.builder.made(value);
    return lowerLinks(rest, readMember(link, object, host), object, host, end);
  };
  if (link.questionDotToken === undefined) return apply(cx);
  const { builder } = cx;
  const cond = emitNullishTest(builder, value);
  let thenValue!: IrValueId;
  let elseValue!: IrValueId;
  const skipped = builder.collectBodyInstrs(() => {
    thenValue = end.skipped(builder);
  });
  const taken = cx.lowerSkippableBody((host) => {
    elseValue = apply(host);
  });
  return builder.emitIfElse({ cond, then: skipped, thenValue, else: taken, elseValue, resultType: end.type });
}

/**
 * `a?.b`, `a?.[k]`, `a?.()`, `o.m?.()` and every longer chain, on operands of any type; (#9032) and the call of a
 * parenthesized one, whose `this` is the object the inner chain read its last member from (§13.3.6.1), `undefined`
 * where a `?.` skipped that. With `deletes`, the symbol of a [[Delete]], the `delete` of the chain ({@link deletesMember}).
 */
export function lowerOptionalChain(
  chain: ts.OptionalChain | ts.CallExpression,
  cx: OptionalChainHost,
  deletes?: string,
): IrValueId {
  return lowerChain(chain, cx, deletes === undefined ? READ : deletesMember(deletes));
}

function lowerChain(chain: ts.OptionalChain | ts.CallExpression, cx: OptionalChainHost, end: ChainEnd): IrValueId {
  const links = chainLinks(chain);
  const inner = calledChain(links[0]!);
  if (inner) {
    const receiver = cx.builder.emitRefCellNew(cx.builder.emitDynUndefined(), irDynamic());
    const callee = lowerChain(inner, cx, {
      ...READ,
      member: (link, object, host) => {
        host.builder.emitRefCellSet(receiver, object);
        return readMember(link, object, host);
      },
    });
    return lowerLinks(links, callee, cx.builder.emitRefCellGet(receiver, irDynamic()), cx, end);
  }
  const callee = isMemberLink(links[0]!) ? cx.superReference(links[0]) : undefined;
  if (callee) return lowerLinks(links.slice(1), callee.read(), callee.base, cx, end);
  const base = links[0]!.expression;
  return lowerLinks(links, functionObjectDynamicValue(cx.lowerExpression(base), base, cx), undefined, cx, end);
}
