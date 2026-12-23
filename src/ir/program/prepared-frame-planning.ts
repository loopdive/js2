// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrAsyncPlan } from "../core/async-plan.js";
import type { CurrentPreparedIrAsyncRuntime } from "../runtime/contracts/prepared.js";
import { ASYNC_RUNTIME_PROVIDERS } from "../runtime/async-providers.js";
import { preparedIrDataMismatch } from "./data.js";
import { FrameDeclarations, frameMachinery } from "./prepared-async-frame-declarations.js";
import { gap, authenticatedRuntime, frameOutcome, primary } from "./prepared-async-frame-layout.js";
import { FrameOperations } from "./prepared-async-frame-operations.js";
import { settledChecks } from "./settled-verdict.js";
import type {
  FrameBridge,
  FrameField,
  FrameValue,
  NativeFrameBridge,
  PreparedFrameInput,
  PreparedFrameOutcome,
  PreparedNativeFrameInput,
} from "./prepared-async-frame-contracts.js";

/**
 * The planner of one native frame kind. The backend plans a frame again at each check that its source is unchanged, so
 * the outcome is kept for an input that can no longer change; any other input is planned at every call.
 */
export function nativeFramePlanner<P, F extends string>(
  feature: F,
  plan: (input: PreparedNativeFrameInput) => P,
): (input: PreparedNativeFrameInput) => PreparedFrameOutcome<P, F> {
  const outcomes = settledChecks<PreparedNativeFrameInput, PreparedFrameOutcome<P, F>>();
  return (input) => outcomes.check(input, () => frameOutcome(input, feature, () => plan(input)));
}

/** A frame layout's rows: its fields and its values. */
type FrameRows = { readonly fields: readonly FrameField[]; readonly values: readonly FrameValue[] };

/**
 * A native frame's bridge requirements: `bridge(role)` admits a role only when the runtime selected the canonical
 * native provider for it; `rows.bridges` lists each admitted role once, in first-use order.
 */
export function nativeFrameBridges(runtime: CurrentPreparedIrAsyncRuntime) {
  const bridges: NativeFrameBridge[] = [];
  const bridge = (role: NativeFrameBridge["role"]): NativeFrameBridge => {
    const feature = role === "async.value.undefined" ? "value.undefined" : "promise.number.bridge";
    const canonical = ASYNC_RUNTIME_PROVIDERS.find((row) => row.id === `native.${feature}`);
    const selected = runtime.providers?.filter((row) => row.feature === feature || row.id === canonical?.id);
    if (!canonical || selected?.length !== 1 || preparedIrDataMismatch(selected[0], canonical) !== undefined)
      return gap(`missing canonical native ${feature} provider`);
    const existing = bridges.find((row) => row.role === role);
    if (existing) return existing;
    const requirement = { kind: "native-helper" as const, role };
    bridges.push(requirement);
    return requirement;
  };
  return { bridge, rows: { bridges } };
}

/** A resolver's own plan rows may not name a row `planFrame` fills. */
type ResolverRows = { readonly [K in keyof ReturnType<typeof sharedFrameRows>]?: never } & {
  readonly [row: string]: unknown;
};

/** What distinguishes one frame planner from another; `planFrame` does everything else. */
interface FrameRecipe<
  K extends IrAsyncPlan["kind"],
  L extends FrameRows,
  B extends FrameBridge,
  R extends ResolverRows,
> {
  readonly mode: "host" | "native";
  readonly kind: K;
  readonly layout: (runtime: CurrentPreparedIrAsyncRuntime) => L;
  /**
   * Declares what the frame's conversions call, in declaration order, and resolves each bridge role to it. `rows`
   * are the resolver's own plan rows, read once the operations are validated.
   */
  readonly resolve: (
    runtime: CurrentPreparedIrAsyncRuntime,
    declarations: FrameDeclarations,
  ) => { readonly rows: R; readonly bridge: (role: NativeFrameBridge["role"]) => B };
  /** The planner's own operations, validated after the states and before the plan rows are read. */
  readonly extend?: (operations: FrameOperations<B>) => void;
}

/**
 * The part every frame planner shares: it authenticates the runtime and the primary entry, lays out the frame,
 * resolves the bridges, validates every state operation and declares the machinery. It returns the shared plan rows
 * (with the resolver's own), the layout and the planned host callbacks.
 */
export function planFrame<
  K extends IrAsyncPlan["kind"],
  L extends FrameRows,
  B extends FrameBridge,
  R extends ResolverRows,
>(input: PreparedFrameInput, recipe: FrameRecipe<K, L, B, R>) {
  const { mode, kind } = recipe;
  if (mode === "native" && Object.hasOwn(input, "callbacks")) gap("native frames cannot publish host callbacks");
  const runtime = authenticatedRuntime(input, mode, kind);
  const entry = primary(input, runtime, mode);
  const layout = recipe.layout(runtime);
  const declarations = new FrameDeclarations(input, entry.entry);
  const resolved = recipe.resolve(runtime, declarations);
  const operations = new FrameOperations(input, runtime, layout.values, resolved.bridge, mode);
  operations.states();
  recipe.extend?.(operations);
  const machinery = frameMachinery<L["fields"][number], K>(declarations, layout.fields, kind);
  return {
    layout,
    callbacks: machinery.callbacks,
    fields: { ...resolved.rows, ...sharedFrameRows(declarations, entry, layout.values, operations, machinery) },
  };
}

/** The plan rows every frame planner shares. */
function sharedFrameRows<B extends FrameBridge, F, A>(
  declarations: FrameDeclarations,
  entry: ReturnType<typeof primary>,
  values: readonly FrameValue[],
  operations: FrameOperations<B>,
  machinery: { readonly frame: F; readonly auxiliaries: A },
) {
  return {
    owner: declarations.input.fn.unitId,
    frame: machinery.frame,
    auxiliaries: machinery.auxiliaries,
    primary: entry,
    values,
    calls: [...operations.calls.values()],
    conversions: operations.conversions,
    undefinedSource: operations.undefinedSource,
    entries: declarations.entries,
  };
}
