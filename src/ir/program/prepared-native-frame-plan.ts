// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrAsyncPlan } from "../core/async-plan.js";
import type { CurrentPreparedIrAsyncRuntime } from "../runtime/contracts/prepared.js";
import { ASYNC_RUNTIME_PROVIDERS } from "../runtime/async-providers.js";
import { preparedIrDataMismatch } from "./data.js";
import { FrameDeclarations, frameMachinery } from "./prepared-async-frame-declarations.js";
import { gap, authenticatedRuntime, primary } from "./prepared-async-frame-layout.js";
import { FrameOperations } from "./prepared-async-frame-operations.js";
import type { FrameField, FrameValue, NativeFrameBridge } from "./prepared-async-frame-contracts.js";
import type { PreparedNativeAsyncFrameInput } from "./prepared-native-async-frame-plan.js";

/**
 * A native frame's bridge requirements: `bridge(role)` admits a role only when the runtime selected the canonical
 * native provider for it, and `bridges` collects each admitted role once, in first-use order.
 */
function nativeFrameBridges(runtime: CurrentPreparedIrAsyncRuntime) {
  const bridges = new Map<NativeFrameBridge["role"], NativeFrameBridge>();
  const bridge = (role: NativeFrameBridge["role"]): NativeFrameBridge => {
    const feature = role === "async.value.undefined" ? "value.undefined" : "promise.number.bridge";
    const canonical = ASYNC_RUNTIME_PROVIDERS.find((row) => row.id === `native.${feature}`);
    const selected = runtime.providers?.filter((row) => row.feature === feature || row.id === canonical?.id);
    if (!canonical || selected?.length !== 1 || preparedIrDataMismatch(selected[0], canonical) !== undefined)
      return gap(`missing canonical native ${feature} provider`);
    const existing = bridges.get(role);
    if (existing) return existing;
    const requirement = { kind: "native-helper" as const, role };
    bridges.set(role, requirement);
    return requirement;
  };
  return { bridge, bridges };
}

/**
 * The part every native frame planner shares: it authenticates the runtime and the primary entry for plan kind
 * `kind`, lays out the frame with `layout`, validates every state operation and declares the machinery. The planner
 * adds its own operations (through `operations`), then reads the shared plan rows with `fields()`.
 */
export function planNativeFrame<
  K extends IrAsyncPlan["kind"],
  L extends { readonly fields: readonly FrameField[]; readonly values: readonly FrameValue[] },
>(input: PreparedNativeAsyncFrameInput, kind: K, layout: (runtime: CurrentPreparedIrAsyncRuntime) => L) {
  if (Object.hasOwn(input, "callbacks")) gap("native frames cannot publish host callbacks");
  const runtime = authenticatedRuntime(input, "native", kind);
  const entry = primary(input, runtime, "native");
  const frameLayout = layout(runtime);
  const declarations = new FrameDeclarations(input);
  const { bridge, bridges } = nativeFrameBridges(runtime);
  const operations = new FrameOperations(input, runtime, frameLayout.values, bridge, "native");
  operations.states();
  const { frame, auxiliaries } = frameMachinery<L["fields"][number], K>(declarations, frameLayout.fields, kind);
  return {
    layout: frameLayout,
    operations,
    fields: () => ({
      owner: input.fn.unitId,
      frame,
      auxiliaries,
      primary: entry,
      values: frameLayout.values,
      calls: [...operations.calls.values()],
      conversions: operations.conversions,
      undefinedSource: operations.undefinedSource,
      bridges: [...bridges.values()],
      entries: declarations.entries,
    }),
  };
}
