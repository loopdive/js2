// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { cpus } from "node:os";

/** (#11024) What a benchmark ran on. Every results file keeps it, so that the website can say how to repeat the run. */
export const measurementEnvironment = () => ({
  node: process.version,
  v8: process.versions.v8,
  cpu: cpus()[0]?.model.trim(),
  cpus: cpus().length,
});
