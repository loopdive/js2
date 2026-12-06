// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { freezePreparedIrValue } from "./data.js";
import { FrameDeclarations, frameMachinery } from "./prepared-async-frame-declarations.js";
import { gap, authenticatedRuntime, primary, frameLayout, frameOutcome } from "./prepared-async-frame-layout.js";
import { FrameOperations } from "./prepared-async-frame-operations.js";
import { nativeFrameBridges } from "./prepared-native-frame-bridges.js";
import type { PreparedNativeAsyncFrameInput } from "./prepared-native-async-frame-plan.js";
import type {
  PreparedNativeGeneratorFrameOutcome,
  PreparedNativeGeneratorFramePlan,
} from "./prepared-async-frame-contracts.js";

/** Descriptive native generator frame recipe: the sibling of `planPreparedNativeAsyncFrame` without a Promise. */
export function planPreparedNativeGeneratorFrame(
  input: PreparedNativeAsyncFrameInput,
): PreparedNativeGeneratorFrameOutcome {
  return frameOutcome(input, "prepared-native-generator-frame", () => {
    if (Object.hasOwn(input, "callbacks")) gap("native frames cannot publish host callbacks");
    const runtime = authenticatedRuntime(input, "native", "generator");
    const entry = primary(input, runtime, "native");
    const layout = frameLayout(runtime, "native");
    const declarations = new FrameDeclarations(input);
    const { bridge, bridges } = nativeFrameBridges(runtime);
    const operations = new FrameOperations(input, runtime, layout.values, bridge, "native");
    operations.states();
    // A completed generator's `next()` returns undefined, so the engine always needs the helper.
    operations.undefined();
    const { frame, auxiliaries } = frameMachinery(declarations, layout.fields, "generator");
    const plan: PreparedNativeGeneratorFramePlan = {
      owner: input.fn.unitId,
      kind: "native-generator",
      frame,
      auxiliaries,
      primary: entry,
      values: layout.values,
      calls: [...operations.calls.values()],
      conversions: operations.conversions,
      undefinedSource: operations.undefinedSource,
      bridges: [...bridges.values()],
      entries: declarations.entries,
    };
    return freezePreparedIrValue(plan) as PreparedNativeGeneratorFramePlan;
  });
}
