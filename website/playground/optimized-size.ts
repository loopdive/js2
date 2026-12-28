// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10217) Asks a worker for the size of a program's optimized build, so that the page neither waits nor stutters. */
import type { CompilerRequest, SizeMessage } from "./compiler-worker.js";
import CompilerWorker from "./compiler-worker.js?worker";
import type { SizeRequest } from "./optimized-build.js";

interface Measurement {
  readonly program: SizeRequest;
  readonly onSize: (size: SizeMessage) => void;
}

/** Kept, because the compiler takes a moment to load. */
let worker: Worker | undefined;
/** What has no answer yet. */
let current: Measurement | undefined;
let isPaused = false;

/** Leaves the processor to something else until {@link resumeMeasuring}. */
export function pauseMeasuring(): void {
  if (!current || isPaused) return;
  worker?.terminate();
  worker = undefined;
  isPaused = true;
}

export function resumeMeasuring(): void {
  if (!current || !isPaused) return;
  isPaused = false;
  const { program, onSize } = current;
  const finish = (size: SizeMessage): void => {
    current = undefined;
    onSize(size);
  };
  worker ??= new CompilerWorker();
  worker.onmessage = ({ data }: MessageEvent<SizeMessage>) => finish(data);
  worker.onerror = () => {
    stopMeasuring();
    onSize(undefined);
  };
  worker.postMessage({ kind: "measure", program } satisfies CompilerRequest);
}

export function stopMeasuring(): void {
  pauseMeasuring();
  current = undefined;
  isPaused = false;
}

/** Hands over the size, or `undefined` for a program without an optimized build. Ends the measurement before it. */
export function measureOptimizedBuild(measurement: Measurement): void {
  stopMeasuring();
  current = measurement;
  isPaused = true;
  resumeMeasuring();
}
