// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const TIME_ORIGIN = Date.now();
module.exports.constants = {
  NODE_PERFORMANCE_GC_MAJOR: 4,
  NODE_PERFORMANCE_GC_MINOR: 1,
  NODE_PERFORMANCE_GC_MINOR_MARK_SWEEP: 2,
  NODE_PERFORMANCE_GC_INCREMENTAL: 8,
  NODE_PERFORMANCE_GC_WEAKCB: 16,
  NODE_PERFORMANCE_GC_FLAGS_NO: 0,
  NODE_PERFORMANCE_GC_FLAGS_CONSTRUCT_RETAINED: 2,
  NODE_PERFORMANCE_GC_FLAGS_FORCED: 4,
  NODE_PERFORMANCE_GC_FLAGS_SYNCHRONOUS_PHANTOM_PROCESSING: 8,
  NODE_PERFORMANCE_GC_FLAGS_ALL_AVAILABLE_GARBAGE: 16,
  NODE_PERFORMANCE_GC_FLAGS_ALL_EXTERNAL_MEMORY: 32,
  NODE_PERFORMANCE_GC_FLAGS_SCHEDULE_IDLE: 64,
};
/** Those that only Node's own modules see. */
const HIDDEN_CONSTANTS = {
  NODE_PERFORMANCE_ENTRY_TYPE_GC: 0,
  NODE_PERFORMANCE_ENTRY_TYPE_HTTP: 1,
  NODE_PERFORMANCE_ENTRY_TYPE_HTTP2: 2,
  NODE_PERFORMANCE_ENTRY_TYPE_NET: 3,
  NODE_PERFORMANCE_ENTRY_TYPE_DNS: 4,
  NODE_PERFORMANCE_ENTRY_TYPE_QUIC: 5,
  NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN_TIMESTAMP: 0,
  NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN: 1,
  NODE_PERFORMANCE_MILESTONE_ENVIRONMENT: 2,
  NODE_PERFORMANCE_MILESTONE_NODE_START: 3,
  NODE_PERFORMANCE_MILESTONE_V8_START: 4,
  NODE_PERFORMANCE_MILESTONE_LOOP_START: 5,
  NODE_PERFORMANCE_MILESTONE_LOOP_EXIT: 6,
  NODE_PERFORMANCE_MILESTONE_BOOTSTRAP_COMPLETE: 7,
};
for (const [name, value] of Object.entries(HIDDEN_CONSTANTS))
  Object.defineProperty(module.exports.constants, name, { value });
/**
 * The first in microseconds since 1970, the second in nanoseconds of the clock of `now`. The others never happen: js2
 * has no loop of libuv.
 */
module.exports.milestones = [TIME_ORIGIN * 1e3, 0, -1, -1, -1, -1, -1, -1];
/** How many observers wait for each type of entry. js2 makes none of these entries itself. */
module.exports.observerCounts = new Uint32Array(6);
module.exports.setupObservers = () => {};
let last = 0;
/** Milliseconds since the program started, whole ones: js2 has no finer clock. It never goes back. */
module.exports.now = () => (last = Math.max(last, Date.now() - TIME_ORIGIN));
module.exports.loopIdleTime = () => 0;
/** Fills the next two, whose numbers of turns and events stay 0. */
module.exports.uvMetricsInfo = () => {};
module.exports.uvMetricsBuffer = new Float64Array(3);
module.exports.uvMetricsBigIntBuffer = new BigInt64Array(3);
absent(module.exports, [
  "Histogram",
  "SlidingWindowHistogram",
  "createELDHistogram",
  "updateGarbageCollectionTracking",
]);
