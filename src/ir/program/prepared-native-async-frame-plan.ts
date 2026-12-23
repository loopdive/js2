// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { freezePreparedIrValue } from "./data.js";
import { frameLayout, withResultField } from "./prepared-async-frame-layout.js";
import { nativeFrameBridges, nativeFramePlanner, planFrame } from "./prepared-frame-planning.js";
import type { PreparedFrameOutcome, PreparedNativeAsyncFramePlan } from "./prepared-async-frame-contracts.js";

export type PreparedNativeAsyncFrameOutcome = PreparedFrameOutcome<
  PreparedNativeAsyncFramePlan,
  "prepared-native-async-frame"
>;
export type { PreparedNativeAsyncFramePlan } from "./prepared-async-frame-contracts.js";

/** Descriptive native frame recipe; complete program/resource acceptance remains mandatory. */
export const planPreparedNativeAsyncFrame = nativeFramePlanner("prepared-native-async-frame", (input) => {
  const { fields, layout } = planFrame(input, {
    mode: "native",
    kind: "async-function",
    layout: (runtime) => withResultField(frameLayout(runtime, "native"), { kind: "native-promise" as const }),
    resolve: nativeFrameBridges,
  });
  const plan: PreparedNativeAsyncFramePlan = {
    ...fields,
    kind: "native",
    resultField: layout.resultField,
  };
  return freezePreparedIrValue(plan) as PreparedNativeAsyncFramePlan;
});
