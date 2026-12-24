// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8920) The two questions about time a program asks its environment. A closed program answers them itself, without a
 * clock; what makes a program for a host with one (`src/runtime/platform/wasi`) finds the functions by these names and gives them
 * the host's answer.
 */
/** `() -> f64`: the time value of now (§21.4.1.3). Without a clock it stands still at the epoch (#8154). */
export const CLOCK_NOW = "js.object.clock-now";
/**
 * `(recorded, deadline) -> f64`: lets the agent's time, last recorded as `recorded`, pass until `deadline`, and answers
 * it. Without a clock no time passes by itself, so it is then the later of the two; asked with the recorded time twice, it
 * only answers.
 */
export const AGENT_WAIT = "js.object.agent-wait";
