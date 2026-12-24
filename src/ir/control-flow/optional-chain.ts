// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8587) Optional chains (§13.3.9) over dynamic values. Where the value before a `?.` is `undefined` or `null`, the
// whole rest of the chain is skipped and the chain is `undefined`, so a chain is lowered as one expression: its links in
// evaluation order, everything after a `?.` in the branch that is taken otherwise.
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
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
  /** The instructions of `lower`, run under a host of its own because a branch may skip them. */
  readonly lowerSkippableBody: (lower: (cx: OptionalChainHost) => void) => IrInstr[];
  /** (#8901) The Reference of a `super` property, whose object is no expression; `undefined` for any other member. */
  readonly superReference: (member: ts.Expression) => CallableReference | undefined;
}

type MemberLink = ts.PropertyAccessExpression | ts.ElementAccessExpression;
type ChainLink = MemberLink | ts.CallExpression;

const isMemberLink = (node: ts.Node): node is MemberLink =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

/**
 * The links of a chain in evaluation order. A call takes its `this` from the member before it, so in `o.m?.()` the
 * member is the first link although the chain begins after it.
 */
function chainLinks(chain: ts.OptionalChain, cx: OptionalChainHost): ChainLink[] {
  const links: ChainLink[] = [];
  let node: ts.Expression = chain;
  while (ts.isOptionalChain(node)) {
    // A private name is no property key: `dynamicMemberRead` would ask for a property called "#x".
    if (ts.isPropertyAccessExpression(node) && ts.isPrivateIdentifier(node.name))
      demoteToLegacy("property-access-unsupported", `ir/from-ast: private name in an optional chain (${cx.funcName})`);
    if (!ts.isNonNullExpression(node)) links.unshift(node);
    node = node.expression;
  }
  const callee = skipOuterExpressions(node);
  if (!ts.isCallExpression(links[0]!) || !isMemberLink(callee)) return links;
  if (ts.isOptionalChain(callee))
    demoteToLegacy(
      "call-resolution-unsupported",
      `ir/from-ast: optional call of a parenthesized optional chain (${cx.funcName})`,
    );
  return [callee, ...links];
}

/** The value of `links` applied to `value`; `receiver` is the object `value` was read from, for a call. */
function lowerLinks(
  [link, ...rest]: readonly ChainLink[],
  value: IrValueId,
  receiver: IrValueId | undefined,
  cx: OptionalChainHost,
): IrValueId {
  if (link === undefined) return value;
  const apply = (host: OptionalChainHost): IrValueId =>
    ts.isCallExpression(link)
      ? lowerLinks(
          rest,
          nativeClosureCall(value, receiver ?? host.builder.emitDynUndefined(), link.arguments, host),
          undefined,
          host,
        )
      : lowerLinks(rest, dynamicMemberRead(link, value, host), value, host);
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

/** `a?.b`, `a?.[k]`, `a?.()`, `o.m?.()` and every longer chain, on operands of any type. */
export function lowerOptionalChain(chain: ts.OptionalChain, cx: OptionalChainHost): IrValueId {
  const links = chainLinks(chain, cx);
  const callee = isMemberLink(links[0]!) ? cx.superReference(links[0]) : undefined;
  if (callee) return lowerLinks(links.slice(1), callee.read(), callee.base, cx);
  const base = links[0]!.expression;
  return lowerLinks(links, functionObjectDynamicValue(cx.lowerExpression(base), base, cx), undefined, cx);
}
