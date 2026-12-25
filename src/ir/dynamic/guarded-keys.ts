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
  readonly resolver?: Pick<IrFromAstResolver, "spelledKeys">;
}

/** `text` as a key that is a constant to its access. */
const constantKey = ({ builder }: GuardedKeyContext, text: string): IrValueId =>
  builder.emitBox(builder.emitStringConst(text), irDynamic(JS_TAG_IDS.String));

/**
 * The value `key` of the computed key `source`: one that the source spells is a constant to its access, any other is
 * none, whatever the lowering knows of it.
 */
export function guardedKey(source: ts.Expression, key: IrValueId, cx: GuardedKeyContext): IrValueId {
  const { builder, resolver } = cx;
  if (!resolver?.spelledKeys) return key;
  const [text, ...others] = resolver.spelledKeys(source);
  const known = builder.isConstantText(key);
  if (text !== undefined && others.length === 0) return known ? key : constantKey(cx, text);
  return known ? builder.emitCall(irRuntimeFuncRef(EVALUATED_KEY_HELPER), [key], irDynamic())! : key;
}

/** The read of `receiver` by the computed key `source`, whose value is `key`: by each name where it has several. */
export function guardedMemberRead(
  receiver: IrValueId,
  source: ts.Expression,
  key: IrValueId,
  cx: GuardedKeyContext,
): IrValueId {
  const { builder } = cx;
  const readBy = (name: IrValueId) => builder.emitDynMemberGet(receiver, name);
  const names = cx.resolver?.spelledKeys?.(source) ?? [];
  if (names.length < 2) return readBy(guardedKey(source, key, cx));
  const readFrom = (index: number): IrValueId => {
    const name = constantKey(cx, names[index]!);
    // The key is one of the names, so the last needs no test.
    if (index === names.length - 1) return readBy(name);
    const isName = builder.emitDynEq(key, name, { loose: false, negate: false });
    const readNamed = () => readBy(constantKey(cx, names[index]!));
    return builder.emitIfElseValue(isName, readNamed, () => readFrom(index + 1), irDynamic());
  };
  return readFrom(0);
}
