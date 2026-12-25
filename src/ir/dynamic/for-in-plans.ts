// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7377) The contracts by which a for-in over a dynamic receiver walks the realm's key snapshot. */
import { PREPARED_FOR_IN_OBJECT } from "../../shared/contracts/in-operator-helper.js";
import type { ts } from "../../ts-api.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../core/callable-bindings.js";
import { SHARED_OBJECT_OPERATION } from "../program/dynamic-object-operations.js";
import { mayBeString } from "./string-lane.js";

/**
 * (#7377) The realm's for-in contracts: the key snapshot (EnumerateObjectProperties), its list, and HasProperty for
 * per-visit liveness.
 */
const FOR_IN_PLAN = Object.freeze({
  keys: irIntrinsicFuncRef("js.object.for-in-keys"),
  len: irIntrinsicFuncRef("js.object.key-list-length"),
  get: irIntrinsicFuncRef("js.object.key-list-get"),
  has: irIntrinsicFuncRef("js.object.has"),
});
/** (#9343) The object to walk of a receiver typed as a string, for which `programObjects` holds the String object. */
const STRING_FOR_IN = Object.freeze({ object: irRuntimeFuncRef(PREPARED_FOR_IN_OBJECT) });
/** (#9116) {@link FOR_IN_PLAN} where a proxy may be on the receiver's prototype chain. */
const PROXY_FOR_IN_PLAN = Object.freeze({
  ...FOR_IN_PLAN,
  keys: irRuntimeFuncRef(SHARED_OBJECT_OPERATION.helperOf("for-in-keys")),
  has: irRuntimeFuncRef(SHARED_OBJECT_OPERATION.helperOf("for-in-visits")),
});

/** (#7377) The contracts of a for-in over `receiver`. */
export const forInPlanOf = (checker: ts.TypeChecker, proxies: boolean) => (receiver: ts.Expression) => ({
  ...(proxies ? PROXY_FOR_IN_PLAN : FOR_IN_PLAN),
  ...(mayBeString(checker.getTypeAtLocation(receiver)) ? STRING_FOR_IN : {}),
});
