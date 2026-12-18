// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8112) A test table where some rows are known to fail on the standalone
 * target. The listed rows run as `it.fails` (they turn red once they pass, so
 * the fix is noticed); the other rows run as ordinary tests. The tracking issue
 * is named at each call site: #8116 for a row that passed on the removed gc
 * target, #8117 for a row that already failed on main before it was removed.
 */
import { it } from "vitest";

export function eachWithKnownFailures<Row>(rows: readonly Row[], knownFailing: (row: Row) => boolean) {
  return (title: string, fn: (...args: Row extends readonly unknown[] ? Row : [Row]) => unknown) => {
    const passing = rows.filter((row) => !knownFailing(row));
    const failing = rows.filter(knownFailing);
    // biome-ignore lint/suspicious/noExplicitAny: vitest's each overloads cannot follow a generic row type
    if (passing.length > 0) it.each(passing as any[])(title, fn as any);
    // biome-ignore lint/suspicious/noExplicitAny: as above
    if (failing.length > 0) it.fails.each(failing as any[])(title, fn as any);
  };
}
