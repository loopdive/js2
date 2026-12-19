// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import type { EmptyObjectExpression } from "./empty-object-literal.js";
import * as dynamicHome from "./dynamic-home-open-object.js";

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

/**
 * Where an admitted empty object value lives: #7128's function-local binding
 * holds the raw externref, #7280's dynamic-home script slot holds it boxed onto
 * the dynamic carrier.
 */
export type OpenCarrierHome = "binding" | "dynamic-home";
