// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9190) Which computed keys `CompileOptions.guardKeys` leaves alone: every lowering of one asks here. */
import type { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrFromAstResolver } from "../from-ast.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { EVALUATED_KEY_HELPER } from "../program/dynamic-realm-calls.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

export interface GuardedKeyContext {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: Pick<IrFromAstResolver, "spelledKey">;
}

/** Whether an access by the computed key `source` finds only what the program stored. */
export const guardsKey = (source: ts.Expression, { resolver }: GuardedKeyContext): boolean =>
  resolver?.spelledKey !== undefined && resolver.spelledKey(source) === undefined;

/**
 * The value `key` of the computed key `source`: one that the source spells is a constant to its access, any other is
 * none, whatever the lowering knows of it.
 */
export function guardedKey(source: ts.Expression, key: IrValueId, cx: GuardedKeyContext): IrValueId {
  const { builder, resolver } = cx;
  const known = builder.isConstantText(key);
  if (!resolver?.spelledKey || known !== guardsKey(source, cx)) return key;
  return known
    ? builder.emitCall(irRuntimeFuncRef(EVALUATED_KEY_HELPER), [key], irDynamic())!
    : builder.emitBox(builder.emitStringConst(resolver.spelledKey(source)!), irDynamic(JS_TAG_IDS.String));
}
