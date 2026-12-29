// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import { REQUEST_BYTES } from "./snapshot.mjs";

const check = (name) => {
  if (name.length >= REQUEST_BYTES || (name && !/^test\.test_\w+(?:\.\w+)*$/.test(name)))
    throw new Error("Invalid test module");
};

export function wasmRunner({ binary, address }, timeout) {
  const module = new WebAssembly.Module(binary);
  return async (name) => {
    check(name);
    const worker = new Worker(new URL("./wasm-worker.mjs", import.meta.url), {
      workerData: { module, address, name },
      // test_ast and test_functools exercise recursion beyond Node's default worker stack.
      resourceLimits: { stackSizeMb: 16 },
    });
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeout);
        worker.once("message", resolve);
        worker.once("error", reject);
        worker.once("exit", (code) => reject(new Error("Wasm worker stopped, exit " + code)));
      });
    } finally {
      clearTimeout(timer);
      await worker.terminate();
    }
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
