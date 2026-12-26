// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The realm's own built-in objects, whatever the program binds their names to: their reads and their errors. */
import { NATIVE_REALM_CATALOG } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { realmIntrinsicHelper } from "../program/dynamic-realm-calls.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

const REALM_CALLABLES: ReadonlySet<string> = new Set(
  NATIVE_REALM_CATALOG.intrinsics.flatMap(({ id, callable }) => (callable ? [id] : [])),
);
/** The typeof result of a realm intrinsic admitted as an identifier read: its catalog row's, callable or not. */
export const realmIntrinsicTypeof = (id: string): "object" | "function" =>
  REALM_CALLABLES.has(id) ? "function" : "object";

/**
 * (#7354 G1) A read of the realm's built-in object `id` (`identifier-read.ts`): one front-end helper, which the
 * dynamic-value legalization writes as `js.object.intrinsic`.
 */
export function lowerRealmIntrinsicRead(id: string, builder: IrFunctionBuilder): IrValueId {
  const tag = realmIntrinsicTypeof(id) === "object" ? JS_TAG_IDS.Object : JS_TAG_IDS.Function;
  return builder.emitCall(irRuntimeFuncRef(realmIntrinsicHelper(id)), [], irDynamic(tag))!;
}

/** Throws a fresh error of the realm's intrinsic constructor `id`, whatever the source binds its name to. */
export function throwRealmError(id: string, message: string, builder: IrFunctionBuilder): IrValueId {
  const ctor = lowerRealmIntrinsicRead(id, builder);
  const error = builder.emitDynConstruct(ctor, [
    builder.emitBox(builder.emitStringConst(message), irDynamic(JS_TAG_IDS.String)),
  ]);
  builder.emitThrow(builder.emitCoerceToExternref(error));
  return builder.emitDynUndefined(JS_TAG_IDS.Undefined);
}
