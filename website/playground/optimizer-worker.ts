// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10229) Optimizes a module as `js2wasm` does by default, away from the page, which would stand still for seconds. */
import { optimizeBinaryAsync, requestedOptimization } from "../../src/optimize.js";
import "./browser-binaryen.js";
import type { OptimizerRequest } from "./optimizer.js";

self.addEventListener("message", async ({ data: { binary, target } }: MessageEvent<OptimizerRequest>) => {
  self.postMessage(
    await optimizeBinaryAsync(binary, { ...requestedOptimization({ optimize: true, target }), isWholeProgram: true }),
  );
});
