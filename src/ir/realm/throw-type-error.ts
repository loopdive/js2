// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { when } from "../arrays/place-loops.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { REALM_RANGE_ERROR, type RealmTypeErrorContract } from "../program/dynamic-realm-calls.js";

/** ToObject's TypeError (§7.1.18) for `undefined` / `null`. */
export const NOT_COERCIBLE = "Cannot convert undefined or null to object";

/**
 * What builds the TypeError: the native `__new_TypeError`, or (#7844) on the Prepared path the realm's contract, whose
 * error a source `catch` reads as a dynamic value (the legalization's own `realmErrorOf` throws the same).
 */
export type TypeErrorMaker = "__new_TypeError" | RealmTypeErrorContract;

export type ErrorText = string | (() => IrValueId);

/** `throw new TypeError(message)` through `maker`, or a RangeError. */
function emitThrowError(
  builder: IrFunctionBuilder,
  message: ErrorText,
  maker: TypeErrorMaker | typeof REALM_RANGE_ERROR,
): void {
  const value = typeof message === "string" ? builder.emitStringConst(message) : message();
  if (maker !== "__new_TypeError") {
    const text = builder.emitCoerceToExternref(value);
    const error = builder.emitCall(irIntrinsicFuncRef(maker), [text], irDynamic());
    // invariant (producer-promise): the realm contract has a result — #4502.
    if (error === null) throw new Error("ir/throw-type-error: realm error contract returned no value");
    builder.emitThrow(builder.emitCoerceToExternref(error));
    return;
  }
  const boxed = builder.emitBox(value, irDynamic(JS_TAG_IDS.String));
  const error = builder.emitCall(irRuntimeFuncRef(maker), [boxed], irVal({ kind: "externref" }));
  // invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
  if (error === null) throw new Error("ir/throw-type-error: TypeError constructor returned no value");
  builder.emitThrow(error);
}

/** `if (cond) throw new TypeError(message)`, by default through the native `__new_TypeError`. */
export function emitThrowTypeErrorIf(
  builder: IrFunctionBuilder,
  cond: IrValueId,
  message: string,
  maker: TypeErrorMaker = "__new_TypeError",
): void {
  when(builder, cond, () => emitThrowError(builder, message, maker));
}

/** (#9091) `if (cond) throw new RangeError(message)`, the realm's. */
export function emitThrowRangeErrorIf(builder: IrFunctionBuilder, cond: IrValueId, message: ErrorText): void {
  when(builder, cond, () => emitThrowError(builder, message, REALM_RANGE_ERROR));
}

/**
 * `throw new TypeError(message)` behind a constant-true branch rather than as
 * a terminator: the code after it still binds, so what the selector admitted
 * after the throwing step stays well-formed.
 */
export function emitThrowTypeErrorAlways(
  builder: IrFunctionBuilder,
  message: string,
  maker: TypeErrorMaker = "__new_TypeError",
): void {
  const always = builder.emitConst({ kind: "bool", value: true }, irVal({ kind: "i32" }));
  emitThrowTypeErrorIf(builder, always, message, maker);
}

/** `if (Type(value) is not Object) throw new TypeError(message)`, for a `dynamic` value: neither an object nor a function. */
export function emitThrowTypeErrorUnlessObject(builder: IrFunctionBuilder, value: IrValueId, message: string): void {
  const unlessFunction = builder.collectBodyInstrs(() => {
    const neither = builder.collectBodyInstrs(() => emitThrowError(builder, message, "__new_TypeError"));
    builder.emitIfStmt({ cond: builder.emitTagTest(value, JS_TAG_IDS.Function), then: [], else: neither });
  });
  builder.emitIfStmt({ cond: builder.emitTagTest(value, JS_TAG_IDS.Object), then: [], else: unlessFunction });
}

/** §7.1.18 ToObject's TypeError, for a `dynamic` value: `undefined` or `null`. */
export function emitThrowTypeErrorIfNullish(
  builder: IrFunctionBuilder,
  value: IrValueId,
  message: string,
  maker: TypeErrorMaker = "__new_TypeError",
): void {
  emitThrowTypeErrorIf(builder, builder.emitTagTest(value, JS_TAG_IDS.Undefined), message, maker);
  emitThrowTypeErrorIf(builder, builder.emitTagTest(value, JS_TAG_IDS.Null), message, maker);
}
