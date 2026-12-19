// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../ts-api.js";
import type { EmptyObjectExpression, OpenCarrierHome } from "./objects/empty-object-literal.js";
import type * as dynamicHome from "./dynamic/dynamic-home-open-object.js";

/** (#7128 S1) Where this empty object value was admitted as an open carrier (undefined: inert, or not admitted). */
export function admittedOpenCarrierHome(expr: EmptyObjectExpression): OpenCarrierHome | undefined {
  return admittedOpenCarrierValues.get(expr);
}

export const admittedOpenCarrierValues = new WeakMap<EmptyObjectExpression, OpenCarrierHome>();

export const admittedOwnPropertyCalls = new WeakMap<ts.CallExpression, dynamicHome.OwnPropertyMethod>();

/** (#7335) The own-property method of a certified `o.<method>(k)` call on a dynamic-home open object. */
export function admittedOwnPropertyCallMethod(call: ts.CallExpression): dynamicHome.OwnPropertyMethod | undefined {
  return admittedOwnPropertyCalls.get(call);
}
