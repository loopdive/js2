// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { memoryBytes } from "./report.mjs";
import { REQUEST_BYTES } from "./snapshot.mjs";
import { wasmProgram } from "./wasm-workers.mjs";

/** Both hosts write the same NUL-padded ASCII request. Discovery has an empty name. */
export function testRequest(name, memlimit) {
  if (name && !/^test\.test_\w+(?:\.\w+)*$/.test(name)) throw new Error("Invalid test module");
  memoryBytes(memlimit);
  const request = memlimit === undefined ? name : name + ":" + memlimit;
  if (request.length >= REQUEST_BYTES) throw new Error("CPython request too long");
  return request;
}

export function wasmRunner({ binary, address }, timeout) {
  const run = wasmProgram(binary);
  return async (name, memlimit) => run(address, testRequest(name, memlimit), timeout);
}

export function nativeRunner(file, timeout) {
  return (name, memlimit) => {
    const result = spawnSync(file, [testRequest(name, memlimit)], {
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
