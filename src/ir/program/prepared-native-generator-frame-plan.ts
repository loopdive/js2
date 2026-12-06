// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { freezePreparedIrValue } from "./data.js";
import { frameLayout, frameOutcome } from "./prepared-async-frame-layout.js";
import { planNativeFrame } from "./prepared-native-frame-plan.js";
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
    const native = planNativeFrame(input, "generator", (runtime) => frameLayout(runtime, "native"));
    // A completed generator's `next()` returns undefined, so the engine always needs the helper.
    native.operations.undefined();
    const plan: PreparedNativeGeneratorFramePlan = { ...native.fields(), kind: "native-generator" };
    return freezePreparedIrValue(plan) as PreparedNativeGeneratorFramePlan;
  });
}
