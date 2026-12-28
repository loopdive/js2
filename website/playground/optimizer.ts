// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { OptimizeResult } from "../../src/optimize.js";
import OptimizerWorker from "./optimizer-worker.js?worker";

export interface OptimizerRequest {
  readonly binary: Uint8Array;
  readonly target: string;
}

/** (#10229) The module as `js2wasm` ships it by default, or as it was, with a warning. */
export function optimizeInWorker(request: OptimizerRequest): Promise<OptimizeResult> {
  const worker = new OptimizerWorker();
  return new Promise<OptimizeResult>((resolve) => {
    worker.onmessage = ({ data }: MessageEvent<OptimizeResult>) => resolve(data);
    worker.onerror = ({ message }) =>
      resolve({ binary: request.binary, optimized: false, warning: message || "The optimizer did not load." });
    worker.postMessage(request);
  }).finally(() => worker.terminate());
}
