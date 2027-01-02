// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Jest and Vitest collect a file's tests and suites, and read them when the whole file has run.
import { atEndOfFile } from "./registry.ts";

let isCollecting = true;
/** What a suite's body adds follows at once. */
export const collected =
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
