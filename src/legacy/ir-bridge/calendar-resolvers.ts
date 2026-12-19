// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ts } from "../../ts-api.js";
import type { IrStandaloneDomCapabilityPlan } from "../../ir/dom/dom-capability-plan.js";
import { makeIrHostDateSnapshotResolver, type IrHostDateSnapshotResolver } from "../../ir/host/host-date.js";
import { makeIrHostVoidCallbackResolver, type IrHostVoidCallbackResolver } from "../../ir/host/host-extern.js";

export interface IrCalendarResolverPlan {
  readonly supportsDateSnapshots: boolean;
  readonly hostVoidCallback?: IrHostVoidCallbackResolver;
  readonly hostDateSnapshot?: IrHostDateSnapshotResolver;
}

/**
 * The one resolver selection claim and plan share: the standalone DOM
 * capability's `addEventListener` callbacks and the standalone clock's Date
 * snapshots.
 */
export function planIrCalendarResolvers(
  checker: ts.TypeChecker,
  standaloneDomCapability: IrStandaloneDomCapabilityPlan | undefined,
  supportsDateSnapshots: boolean,
): IrCalendarResolverPlan {
  const baseCallback =
    standaloneDomCapability?.requiresInteraction === true ? makeIrHostVoidCallbackResolver(checker) : undefined;
  const hostVoidCallback = baseCallback
    ? (call: ts.CallExpression) =>
        standaloneDomCapability?.operation(call)?.importName === "HTMLElement_addEventListener"
          ? baseCallback(call)
          : undefined
    : undefined;
  return {
    supportsDateSnapshots,
    ...(hostVoidCallback ? { hostVoidCallback } : {}),
    ...(supportsDateSnapshots ? { hostDateSnapshot: makeIrHostDateSnapshotResolver(checker) } : {}),
  };
}
