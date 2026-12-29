// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { REQUEST_BYTES } from "./snapshot.mjs";
import { wasmProgram } from "./wasm-workers.mjs";

const check = (name) => {
  if (name.length >= REQUEST_BYTES || (name && !/^test\.test_\w+(?:\.\w+)*$/.test(name)))
    throw new Error("Invalid test module");
};

export function wasmRunner({ binary, address }, timeout) {
  const run = wasmProgram(binary);
  return async (name) => {
    check(name);
    return run(address, name, timeout);
  };
}

export function nativeRunner(file, timeout) {
  return (name) => {
    check(name);
    const result = spawnSync(file, [name], {
      encoding: "utf8",
      timeout,
      killSignal: "SIGKILL",
      maxBuffer: 32 * 1024 * 1024,
    });
    if (result.error?.code === "ETIMEDOUT") throw new Error("timeout");
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw new Error(result.stderr || "Native process stopped, exit " + (result.signal ?? result.status));
    return result.stdout;
  };
}
