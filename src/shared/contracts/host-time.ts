// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8920) The questions about time a program asks its environment. A closed program answers them itself, without a clock;
 * what makes a program for a host with one (`src/runtime/platform/wasi`) finds the functions by these names and gives
 * them the host's answer.
 */
/** `() -> f64`: the time value of now (§21.4.1.3). Without a clock it stands still at the epoch (#8154). */
export const CLOCK_NOW = "js.object.clock-now";
/** `(recorded) -> f64`: the agent's time. Without a clock it is the one the program last recorded. */
export const AGENT_NOW = "js.object.agent-now";
/** `(recorded, deadline) -> f64`: the agent's time once it has passed until `deadline`; at once without a clock. */
export const AGENT_WAIT = "js.object.agent-wait";

/** The capability `clock@1` as an embedder provides it: `() -> f64`, the milliseconds since the epoch. */
export const EMBEDDER_CLOCK = {
  capabilityId: "clock",
  providerId: "embedder",
  module: "env",
  name: "__date_now",
} as const;
