// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10042) Runs one snippet at a time in a worker, which is kept because the compiler takes a moment to load. */
import type { CompilerRequest, SnippetMessage } from "./compiler-worker.js";
import CompilerWorker from "./compiler-worker.js?worker";
import type { LinkedProgram } from "./program-link.js";

/** A program that takes longer is taken for one that never ends. */
const PATIENCE = 10_000;

let worker: Worker | undefined;
/** Ends the run that has no result yet. */
let interrupt: (() => void) | undefined;

/** Compiles and runs the program, and hands over what happens. A new run ends the one before it. */
export function runSnippet(files: LinkedProgram, onMessage: (message: SnippetMessage) => void): void {
  interrupt?.();
  const current = (worker ??= new CompilerWorker());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (): void => {
    clearTimeout(timer);
    interrupt = undefined;
  };
  const end = (text: string): void => {
    finish();
    current.terminate();
    worker = undefined;
    onMessage({ kind: "error", text });
  };
  interrupt = () => end("Stopped, because another snippet was started.");
  current.onerror = ({ message }) => end(message || "The compiler did not load.");
  // Lines still come after the result, from timers and promises.
  current.onmessage = ({ data }: MessageEvent<SnippetMessage>) => {
    if (data.kind === "running") {
      timer = setTimeout(() => end(`Stopped, because it ran for more than ${PATIENCE / 1000} seconds.`), PATIENCE);
    } else if (data.kind === "done" || data.kind === "error") finish();
    onMessage(data);
  };
  current.postMessage({ kind: "run", files } satisfies CompilerRequest);
}
