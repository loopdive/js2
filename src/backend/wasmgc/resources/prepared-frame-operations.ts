// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { PreparedHostAsyncFramePlan } from "../../../ir/program/prepared-async-frame-plan.js";
import type {
  FrameBridge,
  FrameConversionRow,
  FrameUndefinedSource,
} from "../../../ir/program/prepared-async-frame-contracts.js";
import type {
  PreparedFrameCommonResources,
  PreparedFrameFunction,
  PreparedIrFrameMapping,
} from "../../../runtime/wasmgc/async/prepared-async-frame-types.js";

type FrameCall = PreparedHostAsyncFramePlan["calls"][number];
type FrameKeptOperation = Exclude<
  FrameConversionRow<FrameBridge>["operation"] | FrameUndefinedSource<FrameBridge>,
  FrameBridge
>;

/** Every bridge kind; the record type makes a new `FrameBridge` kind a compile error here. */
const BRIDGE_KINDS: Record<FrameBridge["kind"], true> = { helper: true, "native-helper": true };

/**
 * Maps a host or native frame plan's operation rows onto bound functions: each call to its target, and each
 * conversion or undefined source that a bridge lowers to a call of the bridge's function.
 */
export function mapFrameOperations<B extends FrameBridge>(
  plan: {
    readonly calls: readonly FrameCall[];
    readonly conversions: readonly FrameConversionRow<B>[];
    readonly undefinedSource: FrameUndefinedSource<B>;
  },
  call: (row: FrameCall) => PreparedFrameFunction,
  bridge: (operation: B) => PreparedFrameFunction,
): Omit<PreparedIrFrameMapping, "values"> & Pick<PreparedFrameCommonResources, "conversions" | "undefinedSource"> {
  const helper = (operation: B) => ({ kind: "helper" as const, target: bridge(operation) });
  return {
    callTargets: new Map(plan.calls.map((row) => [row.referenceKey, call(row)])),
    callSignatures: new Map(plan.calls.map((row) => [row.referenceKey, { params: row.params, results: row.results }])),
    conversions: plan.conversions.map((row) => ({
      ...row,
      operation: isKept(row.operation) ? row.operation : helper(row.operation),
    })),
    undefinedSource: isKept(plan.undefinedSource) ? plan.undefinedSource : helper(plan.undefinedSource),
  };
}

function isKept(operation: FrameKeptOperation | FrameBridge): operation is FrameKeptOperation {
  return !Object.hasOwn(BRIDGE_KINDS, operation.kind);
}
