// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9190) Which computed keys `CompileOptions.guardKeys` leaves alone: every lowering of one asks here. */
import { identifierValueSymbol, importedSymbol, skipOuterExpressions } from "../../shared/binding-writes.js";
import type { ts } from "../../ts-api.js";
import { spelledKeys } from "../analysis/object-flow/keys.js";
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

/** {@link spelledKeys} of an access in the program of `checker`. */
export const spelledKeysOf = (checker: ts.TypeChecker) => (key: ts.Expression) =>
  spelledKeys(skipOuterExpressions(key), (name) => importedSymbol(checker, identifierValueSymbol(checker, name)));

/** `text` as a key that is a constant to its access. */
const constantKey = ({ builder }: GuardedKeyContext, text: string): IrValueId =>
  builder.emitBox(builder.emitStringConst(text), irDynamic(JS_TAG_IDS.String));

/**
 * The value `key` of a computed key for which the source spells `names`: a single name is a constant to its access, any
 * other key is none, whatever the lowering knows of it.
 */
function keyNamed(names: readonly string[], key: IrValueId, cx: GuardedKeyContext): IrValueId {
  const { builder } = cx;
  const known = builder.isConstantText(key);
  if (names.length === 1) return known ? key : constantKey(cx, names[0]!);
  return known ? builder.emitCall(irRuntimeFuncRef(EVALUATED_KEY_HELPER), [key], irDynamic())! : key;
}

/** The value `key` of the computed key `source` as its access takes it ({@link keyNamed}). */
export function guardedKey(source: ts.Expression, key: IrValueId, cx: GuardedKeyContext): IrValueId {
  const names = cx.resolver?.spelledKeys?.(source);
  return names ? keyNamed(names, key, cx) : key;
}

/** The read of `receiver` by the computed key `source`, whose value is `key`: by each name where it has several. */
export function guardedMemberRead(
  receiver: IrValueId,
  source: ts.Expression,
  key: IrValueId,
  cx: GuardedKeyContext,
): IrValueId {
  const { builder } = cx;
  const read = (name: IrValueId) => builder.emitDynMemberGet(receiver, name);
  const names = cx.resolver?.spelledKeys?.(source);
  if (!names || names.length < 2) return read(names ? keyNamed(names, key, cx) : key);
  const readFrom = (index: number): IrValueId => {
    const name = constantKey(cx, names[index]!);
    // The key is one of the names, so the last needs no test.
    if (index === names.length - 1) return read(name);
    const isName = builder.emitDynEq(key, name, { loose: false, negate: false });
    return builder.emitIfElseValue(
      isName,
      () => read(name),
      () => readFrom(index + 1),
      irDynamic(),
    );
  };
  return readFrom(0);
}
