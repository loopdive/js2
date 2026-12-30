// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Layouts } from "./record-layout.js";

const MIN_GROUPS = 6;

/** The layout lists only traced fields in visit order. A reference stored as
 * i32 is an address and one stored as i64 is a tagged value. Check each offset
 * before skipping a hole. Neither the hole nor the trailing gap is read. */
export function referenceRun(fields: ReturnType<Layouts["references"]>, first: number, width: number) {
  const { storage, offset } = fields[first]!.at;
  const matches = (index: number, expected: number) => {
    const at = fields[index]?.at;
    return at?.storage === storage && at.offset === expected;
  };
  let slots = 1;
  while (matches(first + slots, offset + slots * width)) slots++;
  if (slots >= MIN_GROUPS) return { slots: 1, stride: width, count: slots };
  // Keep the set of shared loops small. Handle single fields and pairs
  // separated by one word of the same width.
  if (slots > 2) return;
  const stride = (slots + 1) * width;
  let count = 1;
  while (
    matches(first + count * slots, offset + count * stride) &&
    (slots === 1 || matches(first + count * slots + 1, offset + count * stride + width))
  )
    count++;
  if (count >= MIN_GROUPS) return { slots, stride, count };
}
