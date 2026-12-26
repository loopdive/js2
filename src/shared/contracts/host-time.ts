// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8920) The questions about time a program asks its environment. A closed program answers them itself, without a clock;
 * what makes a program for a host with one (`src/runtime/platform/wasi`) finds the functions by these names and gives
 * them the host's answer.
 */
/** `() -> f64`: the time value of now (§21.4.1.3). Without a clock it starts at the epoch, and passes with each question. */
export const CLOCK_NOW = "js.object.clock-now";
/** `(recorded) -> f64`: the agent's time. Without a clock it is the one the program last recorded. */
export const AGENT_NOW = "js.object.agent-now";
/**
 * `(recorded, deadline) -> f64`: the agent's time once a blocking `Atomics.wait` let it pass until `deadline`; at once
 * without a clock.
 */
export const AGENT_WAIT = "js.object.agent-wait";

/**
 * `(recorded, deadline) -> f64`: as {@link AGENT_WAIT}, for an agent that has nothing to run until `deadline`. (#9257) A
 * program that returns to its host instead gets the time of now, and is entered again at the deadline; never, where that
 * is infinite.
 */
export const AGENT_REST = "js.object.agent-rest";

/** None of the embedder's functions here may call the program: on linear memory its objects could move (#9441). */

/** The capability `clock@1` as an embedder provides it: `() -> f64`, the milliseconds since the epoch. */
export const EMBEDDER_CLOCK = {
  capabilityId: "clock",
  providerId: "embedder",
  module: "env",
  name: "__date_now",
} as const;

/** (#9257) The capability `monotonic-clock@1`, which never goes back: `() -> f64`, the milliseconds since some start. */
export const EMBEDDER_MONOTONIC_CLOCK = {
  capabilityId: "monotonic-clock",
  providerId: "embedder",
  module: "env",
  name: "__monotonic_now",
} as const;

/**
 * (#9257) The capability `wake@1` as an embedder provides it: `(milliseconds) -> ()` asks to call the program's
 * {@link RESUME} once after that time, instead of what it asked for before; never, where the time is infinite.
 */
export const EMBEDDER_WAKE = {
  capabilityId: "wake",
  providerId: "embedder",
  module: "env",
  name: "__wake_after",
} as const;
