// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9698) `f.call(self, …)` of a function of the program: the call that `Function.prototype.call` makes. */
import { ts } from "../../ts-api.js";
import { propertyRead } from "../analysis/property-patterns.js";
import { throwIfNullish } from "../classes/present-values.js";
import type { IrValueId } from "../core/nodes.js";
import {
  type FunctionObjectLoweringHost,
  functionObjectDynamicValue,
  namedMemberRead,
  nativeClosureCall,
} from "./function-object-lowering.js";

export function lowerCallWithSelf(
  { expression: callee, arguments: [self, ...others] }: ts.CallExpression,
  cx: FunctionObjectLoweringHost,
): IrValueId | undefined {
  const { builder, sealedSites } = cx;
  const read = ts.isOptionalChain(callee) ? undefined : propertyRead(callee, "none");
  if (!self || ts.isSpreadElement(self) || read?.key !== "call") return undefined;
  if (!sealedSites?.callees.isOwn(read.owner) || !sealedSites.callees.isAlways(callee, "Function.prototype.call"))
    return undefined;
  const value = (source: ts.Expression) =>
    builder.made(functionObjectDynamicValue(cx.lowerExpression(source), source, cx));
  const found = value(read.owner);
  const fn = builder.made(throwIfNullish(builder, found, () => void namedMemberRead(builder, found, "call")));
  return nativeClosureCall(fn, value(self), others, cx);
}
