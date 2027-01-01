// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Jest and Vitest collect a file's tests and suites, and read them when the whole file has run.
import { atEndOfFile } from "./registry.ts";

let isCollecting = true;
/** What a suite's body adds follows at once. */
const later =
  (add) =>
  (...args) => {
    if (!isCollecting) return add(...args);
    atEndOfFile(() => {
      isCollecting = false;
      try {
        add(...args);
      } finally {
        isCollecting = true;
      }
    });
  };

function collector(add) {
  const collect = later(add);
  collect.skip = collect.todo = add.skip;
  collect.only = collect.concurrent = collect.sequential = collect;
  collect.each = (...table) => later(add.each(...table));
  collect.for = (rows) => (name, body) => {
    for (const row of rows) collect(name, (context) => body(row, context));
  };
  collect.runIf = (condition) => (condition ? collect : collect.skip);
  collect.skipIf = (condition) => (condition ? collect.skip : collect);
  return collect;
}
export const collected = ({ it, describe }) => ({ it: collector(it), describe: collector(describe) });
