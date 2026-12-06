// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrAsyncPlan } from "../core/async-plan.js";
import type { CurrentPreparedIrAsyncRuntime } from "../runtime/contracts/prepared.js";
import { ASYNC_RUNTIME_PROVIDERS } from "../runtime/async-providers.js";
import { preparedIrDataMismatch } from "./data.js";
import { FrameDeclarations, frameMachinery } from "./prepared-async-frame-declarations.js";
import { gap, authenticatedRuntime, primary } from "./prepared-async-frame-layout.js";
import { FrameOperations } from "./prepared-async-frame-operations.js";
import type {
  FrameBridge,
  FrameField,
  FrameValue,
  NativeFrameBridge,
  PreparedFrameInput,
} from "./prepared-async-frame-contracts.js";

/**
 * A native frame's bridge requirements: `bridge(role)` admits a role only when the runtime selected the canonical
 * native provider for it, and `bridges` collects each admitted role once, in first-use order.
 */
export function nativeFrameBridges(runtime: CurrentPreparedIrAsyncRuntime) {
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

/** What distinguishes one frame planner from another; `planFrame` does everything else. */
interface FrameRecipe<
  K extends IrAsyncPlan["kind"],
  L extends { readonly fields: readonly FrameField[]; readonly values: readonly FrameValue[] },
  B extends FrameBridge,
  R extends object,
> {
  readonly mode: "host" | "native";
  readonly kind: K;
  readonly layout: (runtime: CurrentPreparedIrAsyncRuntime) => L;
  /** Declares what the frame's conversions call, in declaration order, and resolves each bridge role to it. */
  readonly resolve: (
    runtime: CurrentPreparedIrAsyncRuntime,
    declarations: FrameDeclarations,
  ) => R & { readonly bridge: (role: NativeFrameBridge["role"]) => B };
  /** The planner's own operations, validated after the states and before the plan rows are read. */
  readonly extend?: (operations: FrameOperations<B>) => void;
}

/**
 * The part every frame planner shares: it authenticates the runtime and the primary entry, lays out the frame,
 * resolves the bridges, validates every state operation and declares the machinery. It returns the shared plan rows,
 * the layout, the resolved bridges and the planned host callbacks.
 */
export function planFrame<
  K extends IrAsyncPlan["kind"],
  L extends { readonly fields: readonly FrameField[]; readonly values: readonly FrameValue[] },
  B extends FrameBridge,
  R extends object,
>(input: PreparedFrameInput, recipe: FrameRecipe<K, L, B, R>) {
  const { mode, kind } = recipe;
  if (mode === "native" && Object.hasOwn(input, "callbacks")) gap("native frames cannot publish host callbacks");
  const runtime = authenticatedRuntime(input, mode, kind);
  const entry = primary(input, runtime, mode);
  const layout = recipe.layout(runtime);
  const declarations = new FrameDeclarations(input);
  const resolved = recipe.resolve(runtime, declarations);
  const operations = new FrameOperations(input, runtime, layout.values, resolved.bridge, mode);
  operations.states();
  recipe.extend?.(operations);
  const { frame, auxiliaries, callbacks } = frameMachinery<L["fields"][number], K>(declarations, layout.fields, kind);
  return {
    layout,
    resolved,
    callbacks,
    fields: {
      owner: input.fn.unitId,
      frame,
      auxiliaries,
      primary: entry,
      values: layout.values,
      calls: [...operations.calls.values()],
      conversions: operations.conversions,
      undefinedSource: operations.undefinedSource,
      entries: declarations.entries,
    },
  };
}
