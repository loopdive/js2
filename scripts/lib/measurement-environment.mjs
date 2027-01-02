// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { cpus } from "node:os";

/** (#11024) What a benchmark ran on. Every results file keeps it, so that the website can say how to repeat the run. */
export const measurementEnvironment = () => ({
  node: process.version,
  v8: process.versions.v8,
  cpu: cpus()[0]?.model.trim(),
  cpus: cpus().length,
});

/**
 * (#11082) The size of what runs the programs: the executables of Node.js, which contains V8, and of Wasmtime, if it is
 * installed. Nobody ships one without the other parts of them, so they count whole.
 */
export function engineBytes() {
  const sizeOf = (file) => statSync(file).size;
  const v8 = sizeOf(process.execPath);
  try {
    return { v8, wasmtime: sizeOf(execFileSync("which", ["wasmtime"], { encoding: "utf8" }).trim()) };
  } catch {
    return { v8 };
  }
}
