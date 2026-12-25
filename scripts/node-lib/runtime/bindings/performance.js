// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const TIME_ORIGIN = Date.now();
module.exports.constants = {
  NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN_TIMESTAMP: 0,
  NODE_PERFORMANCE_MILESTONE_TIME_ORIGIN: 1,
};
/** The first in microseconds since 1970, the second in nanoseconds of the clock of `now`. */
module.exports.milestones = [TIME_ORIGIN * 1e3, 0];
let last = 0;
/** Milliseconds since the program started, whole ones: js2 has no finer clock. It never goes back. */
module.exports.now = () => (last = Math.max(last, Date.now() - TIME_ORIGIN));
