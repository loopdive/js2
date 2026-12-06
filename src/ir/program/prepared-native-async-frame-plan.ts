// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { freezePreparedIrValue } from "./data.js";
import { FrameDeclarations, frameMachinery } from "./prepared-async-frame-declarations.js";
import {
  gap,
  authenticatedRuntime,
  primary,
  frameLayout,
  frameOutcome,
  withResultField,
} from "./prepared-async-frame-layout.js";
import { FrameOperations } from "./prepared-async-frame-operations.js";
import { nativeFrameBridges } from "./prepared-native-frame-bridges.js";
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
    if (Object.hasOwn(input, "callbacks")) gap("native frames cannot publish host callbacks");
    const runtime = authenticatedRuntime(input, "native");
    const entry = primary(input, runtime, "native");
    const layout = withResultField(frameLayout(runtime, "native"), { kind: "native-promise" as const });
    const declarations = new FrameDeclarations(input);
    const { bridge, bridges } = nativeFrameBridges(runtime);
    const operations = new FrameOperations(input, runtime, layout.values, bridge, "native");
    operations.states();
    const { frame, auxiliaries } = frameMachinery(declarations, layout.fields, "async-function");
    const plan: PreparedNativeAsyncFramePlan = {
      owner: input.fn.unitId,
      kind: "native",
      frame,
      auxiliaries,
      primary: entry,
      resultField: layout.resultField,
      values: layout.values,
      calls: [...operations.calls.values()],
      conversions: operations.conversions,
      undefinedSource: operations.undefinedSource,
      bridges: [...bridges.values()],
      entries: declarations.entries,
    };
    return freezePreparedIrValue(plan) as PreparedNativeAsyncFramePlan;
  });
}
