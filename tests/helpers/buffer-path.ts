// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { NativeStringValueBufferPath } from "../../src/ir/program/native-string-value-demands.js";

/** The steps that lead from a root to a buffer, outermost first. */
export function bufferPathSteps(
  path: NativeStringValueBufferPath | undefined,
): Omit<NativeStringValueBufferPath, "within">[] {
  if (!path) return [];
  const { within, ...step } = path;
  return [...bufferPathSteps(within), step];
}
