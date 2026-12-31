// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { leaves } from "../model/branch-targets.js";
import type { PackedCode } from "./packed-code.js";

/** Whether control can leave the rows from `from` to `to` other than behind the last one, or by an exception. */
export function escapes(
  code: PackedCode,
  from: number,
  to: number,
  depth = 0,
  seen = new Map<number, number>(),
): boolean {
  for (let row = from; row < to; row++) {
    if (leaves(code.shallow(row), depth)) return true;
    for (const list of code.nestedIn(row)) {
      if ((seen.get(list) ?? Infinity) <= depth) continue;
      seen.set(list, depth);
      if (escapes(code, code.start(list), code.end(list), depth + 1, seen)) return true;
    }
  }
  return false;
}
