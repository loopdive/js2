// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9257) `performance.timeOrigin`, a library of its own: only a program that reads it asks its host for the date. It asks
 * at the first read (#10749), so that a program that only names it can still start while compiling.
 */
let started: number | undefined;
Object.defineProperty(performance, "timeOrigin", {
  get: () => (started ??= Date.now() - performance.now()),
  enumerable: true,
  configurable: true,
});

export {};
