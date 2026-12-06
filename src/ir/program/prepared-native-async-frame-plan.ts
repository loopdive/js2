// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { freezePreparedIrValue } from "./data.js";
import { frameLayout, frameOutcome, withResultField } from "./prepared-async-frame-layout.js";
import { planNativeFrame } from "./prepared-native-frame-plan.js";
import type {
  PreparedFrameInput,
  PreparedFrameOutcome,
  PreparedNativeAsyncFramePlan,
} from "./prepared-async-frame-contracts.js";

export type PreparedNativeAsyncFrameInput = Omit<PreparedFrameInput, "callbacks">;
export type PreparedNativeAsyncFrameOutcome = PreparedFrameOutcome<
  PreparedNativeAsyncFramePlan,
  "prepared-native-async-frame"
>;
export type { PreparedNativeAsyncFramePlan } from "./prepared-async-frame-contracts.js";

/** Descriptive native frame recipe; complete program/resource acceptance remains mandatory. */
export function planPreparedNativeAsyncFrame(input: PreparedNativeAsyncFrameInput): PreparedNativeAsyncFrameOutcome {
  return frameOutcome(input, "prepared-native-async-frame", () => {
    const native = planNativeFrame(input, "async-function", (runtime) =>
      withResultField(frameLayout(runtime, "native"), { kind: "native-promise" as const }),
    );
    const plan: PreparedNativeAsyncFramePlan = {
      ...native.fields(),
      kind: "native",
      resultField: native.layout.resultField,
    };
    return freezePreparedIrValue(plan) as PreparedNativeAsyncFramePlan;
  });
}
