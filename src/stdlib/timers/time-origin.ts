// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9257) `performance.timeOrigin`, a library of its own: only a program that reads it asks its host for the date. */
Object.defineProperty(performance, "timeOrigin", {
  value: Date.now() - performance.now(),
  enumerable: true,
  configurable: true,
});
