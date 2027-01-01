// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Node applies symlink flags and package maps to an entire loader. This worker loads only
// builtins and never imports or evaluates the program being linked.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { workerData } from "node:worker_threads";

const { port, ready } = workerData;
port.on("message", ({ id, parent, edge, paths }) => {
  try {
    const file =
      edge === "require"
        ? createRequire(parent).resolve(id, paths ? { paths } : undefined)
        : fileURLToPath(import.meta.resolve(id, pathToFileURL(parent).href));
    port.postMessage({ file });
  } catch (error) {
    const { code, message, requireStack, cause } = error;
    port.postMessage({
      code,
      message,
      requireStack,
      diagnostic: cause instanceof Error ? `${error}\n  [cause]: ${cause}` : String(error),
      syntax: cause instanceof SyntaxError ? cause.message : undefined,
    });
  }
  Atomics.store(ready, 0, 1);
  Atomics.notify(ready, 0);
});
port.postMessage("ready");
