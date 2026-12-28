// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { CompileResult } from "../../src/index.js";
import type { CompilerRequest } from "./compiler-worker.js";
import CompilerWorker from "./compiler-worker.js?worker";
import { changesTo } from "./live-build.js";
import type { SizeRequest } from "./optimized-build.js";

/** Keep one compiler warm. A superseded build must not make the newest edit wait in a queue. */
export class BuildWorker {
  private worker?: Worker;
  private previous?: SizeRequest;
  private result?: CompileResult;
  private pending?: (result?: CompileResult) => void;

  private stop(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.previous = this.result = undefined;
    this.pending?.();
    this.pending = undefined;
  }

  async build(request: SizeRequest): Promise<CompileResult | undefined> {
    if (this.pending) this.stop();
    const delta = changesTo(request, this.previous?.sources ?? {});
    if (
      this.result &&
      this.previous &&
      this.previous.entry === request.entry &&
      this.previous.options.target === request.options.target &&
      this.previous.options.webgpu === request.options.webgpu &&
      !Object.keys(delta.changed).length &&
      JSON.stringify(Object.keys(this.previous.sources)) === JSON.stringify(delta.paths)
    )
      return this.result;

    const worker = (this.worker ??= new CompilerWorker());
    return new Promise((resolve, reject) => {
      this.pending = resolve;
      worker.onmessage = ({ data }: MessageEvent<{ result: CompileResult } | { error: string }>) => {
        if (this.worker !== worker) return;
        this.pending = undefined;
        this.previous = request;
        this.result = undefined;
        if ("error" in data) return reject(new Error(data.error));
        this.result = data.result;
        resolve(data.result);
      };
      worker.onerror = ({ message }) => {
        if (this.worker !== worker) return;
        this.pending = undefined;
        this.stop();
        reject(new Error(message || "The compiler worker did not load."));
      };
      worker.postMessage({ kind: "build", delta } satisfies CompilerRequest);
    });
  }
}
