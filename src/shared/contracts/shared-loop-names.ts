// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) The two functions of a loop that threads can share have one name with these ends: the one that runs all
 * passes, for which a host may put its own, and the one that runs some of them. No function of a source is named so.
 */
export const SHARED_LOOP_NAMES = {
  "loop-launch": "<launch>",
  "loop-share": "<share>",
} as const;
