// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { freezePreparedIrValue } from "./data.js";
import { frameLayout, frameOutcome } from "./prepared-async-frame-layout.js";
import { nativeFrameBridges, planFrame } from "./prepared-frame-planning.js";
import type {
  PreparedNativeFrameInput,
  PreparedNativeGeneratorFrameOutcome,
  PreparedNativeGeneratorFramePlan,
} from "./prepared-async-frame-contracts.js";

/** Descriptive native generator frame recipe: the sibling of `planPreparedNativeAsyncFrame` without a Promise. */
export function planPreparedNativeGeneratorFrame(input: PreparedNativeFrameInput): PreparedNativeGeneratorFrameOutcome {
  return frameOutcome(input, "prepared-native-generator-frame", () => {
    const { fields, resolved } = planFrame(input, {
      mode: "native",
      kind: "generator",
      layout: (runtime) => frameLayout(runtime, "native"),
      resolve: nativeFrameBridges,
      // A completed generator's `next()` returns undefined, so the engine always needs the helper.
      extend: (operations) => operations.undefined(),
    });
    const plan: PreparedNativeGeneratorFramePlan = {
      ...fields,
      kind: "native-generator",
      bridges: [...resolved.bridges.values()],
    };
    return freezePreparedIrValue(plan) as PreparedNativeGeneratorFramePlan;
  });
}
